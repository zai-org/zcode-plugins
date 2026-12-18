#!/usr/bin/env python3
"""APK 处理：看信息、改包名、改版本号、重新签名、对齐。

只依赖 Python 标准库。不需要 JDK、Android SDK、apksigner——签名和 zip 对齐都是这里自己算的。

用法（一般由 scripts/ipa apk 转发过来）：
  apk.py info    app.apk
  apk.py rename  app.apk --package com.new.id [-o out.apk]
  apk.py sign    app.apk [-o out.apk] [--key k.pem --cert c.pem] [--ks store.p12]
  apk.py align   app.apk [-o out.apk]
  apk.py build   app.apk [--package ...] [-o out.apk]      # 改包名 + 对齐 + 签名，一次做完
"""

import argparse
import base64
import binascii
import hashlib
import json
import os
import shutil
import struct
import subprocess
import tempfile
import sys
import time
import zipfile

EOCD_SIG = 0x06054B50
CD_SIG = 0x02014B50
LFH_SIG = 0x04034B50


class ApkError(Exception):
    pass


# ---------------------------------------------------------------- zip

class Entry:
    __slots__ = ("name", "method", "flags", "crc", "csize", "usize",
                 "extra", "comment", "data", "lho")

    def __init__(self, name, method, flags, crc, csize, usize, extra, comment, data, lho=0):
        self.name = name
        self.method = method
        self.flags = flags
        self.crc = crc
        self.csize = csize
        self.usize = usize
        self.extra = extra
        self.comment = comment
        self.data = data
        self.lho = lho


def read_zip(blob):
    """把 zip 拆成条目列表，压缩数据原样留着，不重新压，免得改变体积和 CRC。"""
    n = len(blob)
    pos = blob.rfind(b"PK\x05\x06", max(0, n - 66000))
    if pos < 0:
        raise ApkError("不是有效的 zip/apk：找不到中央目录结尾")
    (_, disk, cd_disk, n_this, n_total, cd_size, cd_off, clen) = struct.unpack_from("<IHHHHIIH", blob, pos)
    if n_this != n_total or cd_disk != 0:
        raise ApkError("这是分卷 zip，不支持")
    entries = []
    p = cd_off
    for _ in range(n_total):
        if struct.unpack_from("<I", blob, p)[0] != CD_SIG:
            raise ApkError("中央目录损坏")
        (_, _, _vm, flags, method, mtime, mdate, crc, csize, usize, nlen, elen, clen2,
         _dstart, _iattr, _eattr, lho) = struct.unpack_from("<IHHHHHHIIIHHHHHII", blob, p)
        name = blob[p + 46:p + 46 + nlen].decode("utf-8", "replace")
        extra = blob[p + 46 + nlen:p + 46 + nlen + elen]
        comment = blob[p + 46 + nlen + elen:p + 46 + nlen + elen + clen2]
        if lho + 30 > n or struct.unpack_from("<I", blob, lho)[0] != LFH_SIG:
            raise ApkError("本地文件头损坏：" + name)
        lnlen, lelen = struct.unpack_from("<HH", blob, lho + 26)
        start = lho + 30 + lnlen + lelen
        data = blob[start:start + csize]
        if len(data) != csize:
            raise ApkError("数据被截断：" + name)
        entries.append(Entry(name, method, flags, crc, csize, usize, extra, comment, data, lho))
        p += 46 + nlen + elen + clen2
    return entries


def _align_extra(extra, cur_offset, need, entry_name):
    """给本地头补对齐用的 extra，让 data 落在 need 的整数倍上。
    Android 的对齐要求只针对 stored（不压缩）的条目，压缩条目随便补，但补了也不影响。"""
    pad = (-(cur_offset + 30 + len(entry_name.encode("utf-8")) + len(extra))) % need
    if pad == 0:
        return extra
    # 4 字节的 alignment extra 头（id 0xd935）+ 填充
    if pad < 6:
        extra = extra + b"\x00" * pad
        return extra
    body = pad - 4
    return extra + struct.pack("<HH", 0xD935, body) + b"\x00" * body


def build_zip(entries, page_align_so=True, force_align=4):
    """重新拼 zip：条目顺序照旧，本地头补齐尺寸，按需对齐；返回 (body, cd_bytes, cd_offset)。"""
    out = bytearray()
    centrals = []
    for e in entries:
        name_b = e.name.encode("utf-8")
        method, flags = e.method, e.flags & ~0x08  # 清掉 data descriptor 位，尺寸直接写头里
        if e.name.endswith(".so") and page_align_so:
            need = 16384
        elif method == 0:
            need = force_align
        else:
            need = 0
        extra = _align_extra(e.extra, len(out), need, e.name) if need else e.extra
        lho = len(out)
        out += struct.pack("<IHHHHHIIIHH", LFH_SIG, 20, flags, method, 0, 0x21,
                           e.crc, e.csize, e.usize, len(name_b), len(extra))
        out += name_b + extra
        out += e.data
        centrals.append(struct.pack("<IHHHHHHIIIHHHHHII", CD_SIG, 20, 20, flags, method, 0, 0x21,
                                    e.crc, e.csize, e.usize, len(name_b), len(e.extra),
                                    len(e.comment), 0, 0, 0, lho)
                        + name_b + e.extra + e.comment)
    cd_off = len(out)
    cd = b"".join(centrals)
    return bytes(out), cd, cd_off


def finish_zip(body_cd, count, cd_size, cd_off, comment=b"", sign_block_off=None):
    """拼 EOCD。sign_block_off 给了就把 CD 偏移写成签名块的位置（v2 的要求）。"""
    eocd_off = len(body_cd)
    cd_field = sign_block_off if sign_block_off is not None else cd_off
    return body_cd + struct.pack("<IHHHHIIH", EOCD_SIG, 0, 0, count, count,
                                 cd_size, cd_field, len(comment)) + comment


# ---------------------------------------------------------------- 签名

SHA256_DIGEST_INFO = bytes.fromhex("3031300d060960864801650304020105000420")


def _der_len(n):
    if n < 0x80:
        return bytes([n])
    b = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(b)]) + b


def _der(tag, payload):
    return bytes([tag]) + _der_len(len(payload)) + payload


def _der_int(v, signed=True):
    if v == 0:
        return _der(0x02, b"\x00")
    b = v.to_bytes((v.bit_length() + 8) // 8, "big")
    return _der(0x02, b)


def _der_oid(dotted):
    parts = [int(x) for x in dotted.split(".")]
    body = bytes([parts[0] * 40 + parts[1]])
    for p in parts[2:]:
        chunk = [p & 0x7F]
        p >>= 7
        while p:
            chunk.append(0x80 | (p & 0x7F))
            p >>= 7
        body += bytes(reversed(chunk))
    return _der(0x06, body)


def _pem_of(text, label):
    begin = "-----BEGIN %s-----" % label
    end = "-----END %s-----" % label
    if begin not in text:
        return None
    body = text.split(begin, 1)[1].split(end, 1)[0]
    return base64.b64decode("".join(body.split()))


def _read_der_item(buf, pos):
    tag = buf[pos]
    pos += 1
    length = buf[pos]
    pos += 1
    if length & 0x80:
        cnt = length & 0x7F
        length = int.from_bytes(buf[pos:pos + cnt], "big")
        pos += cnt
    return tag, buf[pos:pos + length], pos + length


class Identity:
    """签名身份：一把 RSA 私钥 + 一张证书。"""

    def __init__(self, key_der, cert_der):
        self.n, self.e, self.d = self._parse_rsa_key(key_der)
        self.cert = cert_der
        self.k = (self.n.bit_length() + 7) // 8

    @staticmethod
    def _parse_rsa_key(der):
        tag, body, _ = _read_der_item(der, 0)
        if tag != 0x30:
            raise ApkError("私钥不是 DER SEQUENCE")
        # PKCS#8：SEQUENCE{version, alg, OCTET STRING{RSAPrivateKey}}
        tag2, body2, nxt = _read_der_item(body, 0)
        if tag2 == 0x02 and nxt < len(body):
            tag3, alg, nxt2 = _read_der_item(body, nxt)
            if tag3 == 0x30:
                tag4, octets, _ = _read_der_item(body, nxt2)
                if tag4 != 0x04:
                    raise ApkError("PKCS#8 里没找到私钥数据")
                tag5, body, _ = _read_der_item(octets, 0)
                if tag5 != 0x30:
                    raise ApkError("RSAPrivateKey 结构不对")
        ints = []
        p = 0
        while p < len(body):
            tag, val, p = _read_der_item(body, p)
            if tag == 0x02:
                ints.append(int.from_bytes(val, "big"))
        if len(ints) < 4:
            raise ApkError("私钥里取不到 n/e/d")
        return ints[1], ints[2], ints[3]

    @classmethod
    def from_pem(cls, key_pem, cert_pem):
        key_der = _pem_of(key_pem, "PRIVATE KEY") or _pem_of(key_pem, "RSA PRIVATE KEY")
        if key_der is None:
            raise ApkError("私钥要 PEM 格式（BEGIN PRIVATE KEY 或 BEGIN RSA PRIVATE KEY）")
        cert_der = _pem_of(cert_pem, "CERTIFICATE")
        if cert_der is None:
            raise ApkError("证书要 PEM 格式（BEGIN CERTIFICATE）")
        return cls(key_der, cert_der)

    @property
    def spki(self):
        """SubjectPublicKeyInfo，v2 块里要带公钥，从 cert 里抠太绕，这里直接按 n/e 组出来。"""
        rsa_pub = _der(0x30, _der_int(self.n) + _der_int(self.e))
        alg = _der(0x30, _der_oid("1.2.840.113549.1.1.1") + b"\x05\x00")
        return _der(0x30, alg + _der(0x03, b"\x00" + rsa_pub))

    def sign(self, data, digestinfo_prefix=SHA256_DIGEST_INFO):
        digest = hashlib.sha256(data).digest()
        t = digestinfo_prefix + digest
        em = b"\x00\x01" + b"\xff" * (self.k - 3 - len(t)) + b"\x00" + t
        s = pow(int.from_bytes(em, "big"), self.d, self.n)
        return s.to_bytes(self.k, "big")


def _lp(b):
    return struct.pack("<I", len(b)) + b


def _v2_sign(identity, digest, cert_der):
    digests = _lp(struct.pack("<I", 0x0103) + _lp(digest))
    certs = _lp(_lp(cert_der))
    attrs = _lp(b"")
    signed_data = _lp(digests) + certs + attrs
    signature = identity.sign(signed_data)
    sigs = _lp(struct.pack("<I", 0x0103) + _lp(signature))
    signer = _lp(signed_data) + _lp(sigs) + _lp(identity.spki)
    return _lp(_lp(signer))


def v2_digest(body, cd, eocd_for_digest):
    """v2 内容摘要（与 apksig 一致的两层结构）：
    1. 把「条目区 / 中央目录 / EOCD」三段各自按 1MB 切块（空段不产生块）；
    2. 每块单独算 SHA256(0xa5 || u32le(块长) || 块内容)，按顺序收集这些块摘要；
    3. 最终摘要 = SHA256(0x5a || u32le(块数) || 所有块摘要拼接)。
    注意：不是对整个数据流直接做一次 SHA256，那样算出来的值 apksigner 一定不认。"""
    chunk_digests = []
    for seg in (body, cd, eocd_for_digest):
        mv = memoryview(seg)
        for i in range(0, len(mv), 1024 * 1024):
            chunk = mv[i:i + 1024 * 1024]
            h = hashlib.sha256()
            h.update(struct.pack("<BI", 0xA5, len(chunk)))
            h.update(chunk)
            chunk_digests.append(h.digest())
    h = hashlib.sha256()
    h.update(struct.pack("<BI", 0x5A, len(chunk_digests)))
    for d in chunk_digests:
        h.update(d)
    return h.digest()


def build_signing_block(pairs):
    body = b"".join(struct.pack("<QI", 4 + len(v), i) + v for i, v in pairs)
    size = len(body) + 8 + 16
    return struct.pack("<Q", size) + body + struct.pack("<Q", size) + b"APK Sig Block 42"


# ---------------------------------------------------------------- v1（JAR 签名）

def _v1_manifest(entries):
    lines = [b"Manifest-Version: 1.0\r\n", b"Created-By: dsh-ipa-build\r\n", b"\r\n"]
    for e in entries:
        if e.name.upper().startswith("META-INF/") and e.name.upper().endswith((".SF", ".RSA", ".DSA", ".EC", "MANIFEST.MF")):
            continue
        data = e.data if e.method == 0 else _inflate(e.data)
        digest = base64.b64encode(hashlib.sha256(data).digest()).decode()
        lines.append(("Name: %s\r\n" % e.name).encode())
        lines.append(("SHA-256-Digest: %s\r\n\r\n" % digest).encode())
    return b"".join(lines)


def _v1_sf(manifest, schemes=()):
    """signature file。schemes 里填了 2 就写 X-Android-APK-Signed，
    不留这一行的话 v2 签名块能被整段撕掉还不被老系统发现（apksigner 会为此报警告）。"""
    digest = base64.b64encode(hashlib.sha256(manifest).digest()).decode()
    head = "Signature-Version: 1.0\r\nCreated-By: dsh-ipa-build\r\nSHA-256-Digest-Manifest: %s\r\n" % digest
    if schemes:
        head += "X-Android-APK-Signed: %s\r\n" % ", ".join(str(x) for x in schemes)
    head += "\r\n"
    parts = [head.encode()]
    for section in manifest.split(b"\r\n\r\n"):
        if not section.strip() or not section.startswith(b"Name: "):
            continue
        sec = section + b"\r\n\r\n"
        d = base64.b64encode(hashlib.sha256(sec).digest()).decode()
        name = section.split(b"\r\n", 1)[0].decode()
        parts.append(("%s\r\nSHA-256-Digest: %s\r\n\r\n" % (name, d)).encode())
    return b"".join(parts)


def _v1_pkcs7(identity, sf_bytes):
    """v1 JAR 签名块。apksigner 默认不写 signed attributes，直接对 .SF 字节求签名，
    这里照同一个做法来，兼容性最好。"""
    sha256 = _der(0x30, _der_oid("2.16.840.1.101.3.4.2.1") + b"\x05\x00")
    data_oid = _der_oid("1.2.840.113549.1.7.1")
    signed_oid = _der_oid("1.2.840.113549.1.7.2")
    sig = identity.sign(sf_bytes)
    issuer, serial = _cert_issuer_serial(identity.cert)
    signer_info = _der(0x30,
                       _der_int(1)
                       + _der(0x30, _der(0x30, issuer) + _der_int(serial))
                       + sha256
                       + _der(0x30, _der_oid("1.2.840.113549.1.1.1") + b"\x05\x00")
                       + _der(0x04, sig))
    signed_data = _der(0x30,
                       _der_int(1)
                       + _der(0x31, sha256)
                       + _der(0x30, data_oid)
                       + _der(0xA0, identity.cert)
                       + _der(0x31, signer_info))
    return _der(0x30, signed_oid + _der(0xA0, signed_data))


def _cert_issuer_serial(cert_der):
    """从证书里抠 issuer 的完整 DER 和序列号，v1 的 SignerInfo 需要。"""
    _, tbs_seq, _ = _read_der_item(cert_der, 0)   # Certificate SEQUENCE
    _, tbs, _ = _read_der_item(tbs_seq, 0)        # TBSCertificate SEQUENCE
    tag0, _, p0 = _read_der_item(tbs, 0)
    p = p0 if tag0 == 0xA0 else 0                 # v1 证书没有 [0] version
    tag, serial_b, p = _read_der_item(tbs, p)  # serialNumber
    serial = int.from_bytes(serial_b, "big")
    tag, alg, p = _read_der_item(tbs, p)       # signature alg
    tag, issuer, p = _read_der_item(tbs, p)    # issuer Name
    return issuer, serial


def _inflate(raw):
    import zlib
    return zlib.decompress(raw, -15)


def _deflate(data):
    import zlib
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return c.compress(data) + c.flush()


# ---------------------------------------------------------------- AXML

class AXML:
    """二进制 AndroidManifest.xml。只做改字符串这件事，其余原样保留。"""

    def __init__(self, blob):
        self.blob = bytearray(blob)
        if struct.unpack_from("<H", blob, 0)[0] != 0x0003:
            raise ApkError("AndroidManifest.xml 不是二进制 XML")
        self.chunks = []
        self.pool = None
        p = 8
        while p < len(blob):
            ctype, hsize, size = struct.unpack_from("<HHI", blob, p)
            self.chunks.append((ctype, p, hsize, size))
            if ctype == 0x0001 and self.pool is None:
                self.pool = self._read_pool(p, hsize, size)
            p += size

    def _read_pool(self, off, hsize, size):
        b = self.blob
        count, styles, flags, strings_start, styles_start = struct.unpack_from("<IIIII", b, off + 8)
        utf8 = bool(flags & 0x100)
        offsets = [struct.unpack_from("<I", b, off + hsize + 4 * i)[0] for i in range(count)]
        base = off + strings_start
        out = []
        for o in offsets:
            q = base + o
            if utf8:
                q = self._skip_utf8_len(b, q)
                n = self._read_utf8_len(b, q)
                raw = bytes(b[q[0]:q[0] + n[0]])
                out.append((raw, utf8))
            else:
                n = struct.unpack_from("<H", b, q)[0]
                q += 2
                raw = bytes(b[q:q + n * 2])
                out.append((raw, utf8))
        return out

    @staticmethod
    def _read_utf8_len(b, q):
        first = b[q]
        if first & 0x80:
            return ((first & 0x7F) << 8) | b[q + 1], q + 2
        return first, q + 1

    @classmethod
    def _skip_utf8_len(cls, b, q):
        _, q = cls._read_utf8_len(b, q)   # utf-16 长度
        _, q = cls._read_utf8_len(b, q)   # utf-8 长度
        return q

    def strings(self):
        return [s.decode("utf-8" if u else "utf-16le", "replace") for s, u in self.pool]

    def replace_string(self, index, value):
        raw, utf8 = self.pool[index]
        self.pool[index] = (value.encode("utf-8" if utf8 else "utf-16le"), utf8)

    def find_attribute(self, wanted):
        """找 <manifest> 上某个属性，返回 (属性值在 pool 里的下标, 类型)。"""
        for ctype, off, hsize, size in self.chunks:
            if ctype != 0x0102:
                continue
            name_idx = struct.unpack_from("<I", self.blob, off + 20)[0]
            if self.strings()[name_idx] != "manifest":
                continue
            attr_start, attr_size, attr_count = struct.unpack_from("<HHH", self.blob, off + 24)
            base = off + 16 + attr_start
            for i in range(attr_count):
                a = base + i * attr_size
                nidx = struct.unpack_from("<I", self.blob, a + 4)[0]
                raw = struct.unpack_from("<I", self.blob, a + 8)[0]
                dtype = self.blob[a + 15]
                data = struct.unpack_from("<I", self.blob, a + 16)[0]
                if self.strings()[nidx] == wanted:
                    return ("", a, raw, dtype, data)
            break
        return None

    def set_package(self, new_pkg):
        hit = self.find_attribute("package")
        if not hit:
            raise ApkError("manifest 里没有 package 属性")
        _, attr_off, raw, dtype, data = hit
        idx = raw if dtype == 0x03 else data
        old = self.strings()[idx] if dtype == 0x03 else None
        self.replace_string(idx, new_pkg)
        return old

    def set_version(self, code=None, name=None):
        if code is not None:
            hit = self.find_attribute("versionCode")
            if hit:
                _, a, _raw, _dt, _data = hit
                struct.pack_into("<I", self.blob, a + 16, code)  # typedValue.data（ns/name/raw 各 4，size2+res0+type 各 1）
        if name is not None:
            hit = self.find_attribute("versionName")
            if hit:
                _, a, raw, dtype, data = hit
                idx = raw if dtype == 0x03 else data
                self.replace_string(idx, name)
        return True

    def rebuild(self):
        """把字符串池重新拼出来，再把整份 XML 的尺寸改对。"""
        b = self.blob
        pool_chunk = next(c for c in self.chunks if c[0] == 0x0001)
        _, pool_off, pool_hsize, pool_size = pool_chunk
        flags = struct.unpack_from("<I", b, pool_off + 16)[0]
        utf8 = bool(flags & 0x100)
        # 重新排字符串数据
        data = bytearray()
        offsets = []
        for raw, is8 in self.pool:
            offsets.append(len(data))
            if is8:
                n = len(raw)
                u16 = len(raw.decode("utf-8", "replace"))
                data += _utf8_len(u16) + _utf8_len(n) + raw + b"\x00"
            else:
                n = len(raw) // 2
                data += struct.pack("<H", n) + raw + b"\x00\x00"
        while len(data) % 4:
            data += b"\x00"
        hsize = 28
        strings_start = hsize + 4 * len(self.pool)
        while strings_start % 4:
            strings_start += 1
        head = struct.pack("<HHIIIIII", 0x0001, hsize,
                           strings_start + len(data), len(self.pool), 0, flags,
                           strings_start, 0)
        new_pool = head + b"".join(struct.pack("<I", o) for o in offsets) + bytes(data)
        delta = len(new_pool) - pool_size
        out = bytes(b[:pool_off]) + new_pool + bytes(b[pool_off + pool_size:])
        # 改总长度
        total = struct.unpack_from("<I", out, 4)[0] + delta
        out = bytearray(out)
        struct.pack_into("<I", out, 4, total)
        return bytes(out)


def _utf8_len(n):
    if n <= 0x7F:
        return bytes([n])
    return bytes([0x80 | (n >> 8), n & 0xFF])


# ---------------------------------------------------------------- 高层动作

META_NAMES = ("META-INF/MANIFEST.MF", "META-INF/CERT.SF", "META-INF/CERT.RSA")


def _strip_signature(entries):
    """去掉旧的 v1 签名文件。签名方名字不一定是 CERT（真机上见过 ANDROIDD.RSA 之类），
    所以按扩展名判断，只认 META-INF 根目录下这一层。"""
    kept = []
    for e in entries:
        up = e.name.upper()
        if up.startswith("META-INF/") and "/" not in up[len("META-INF/"):] \
                and up.rsplit(".", 1)[-1] in ("MF", "SF", "RSA", "DSA", "EC"):
            continue
        kept.append(e)
    return kept


def _replace_entry(entries, name, blob):
    for e in entries:
        if e.name == name:
            e.data = _deflate(blob)
            e.method = 8
            e.csize = len(e.data)
            e.usize = len(blob)
            e.crc = binascii.crc32(blob) & 0xFFFFFFFF
            e.flags &= ~0x08
            return True
    return False


def load_apk(path):
    with open(path, "rb") as f:
        return read_zip(f.read())


def manifest_of(entries):
    for e in entries:
        if e.name == "AndroidManifest.xml":
            return e
    raise ApkError("apk 里没有 AndroidManifest.xml")


def _ensure_unique(entries):
    names = [e.name for e in entries]
    if len(names) != len(set(names)):
        raise ApkError("apk 里有重名条目，不敢动")


def cmd_info(args):
    entries = load_apk(args.apk)
    mf = manifest_of(entries)
    ax = AXML(_inflate(mf.data) if mf.method else mf.data)
    attrs = {}
    for key in ("package", "versionCode", "versionName", "compileSdkVersion"):
        hit = ax.find_attribute(key)
        if not hit:
            continue
        _, _a, raw, dtype, data = hit
        if dtype == 0x03:
            attrs[key] = ax.strings()[raw]
        elif dtype == 0x10:
            attrs[key] = data
        else:
            attrs[key] = data
    uses = {}
    blob = ax.blob
    for ctype, off, hsize, size in ax.chunks:
        if ctype != 0x0102:
            continue
        nidx = struct.unpack_from("<I", blob, off + 20)[0]
        nm = ax.strings()[nidx]
        if nm != "uses-sdk":
            continue
        attr_start, attr_size, attr_count = struct.unpack_from("<HHH", blob, off + 24)
        base = off + 16 + attr_start
        for i in range(attr_count):
            a = base + i * attr_size
            anidx = struct.unpack_from("<I", blob, a + 4)[0]
            adt = blob[a + 15]
            adata = struct.unpack_from("<I", blob, a + 16)[0]
            uses[ax.strings()[anidx]] = adata
    abis, native = set(), 0
    for e in entries:
        if e.name.startswith("lib/") and e.name.count("/") >= 2:
            abis.add(e.name.split("/")[1])
            native += 1
    info = {
        "路径": os.path.abspath(args.apk),
        "大小": os.path.getsize(args.apk),
        "包名": attrs.get("package"),
        "versionCode": attrs.get("versionCode"),
        "versionName": attrs.get("versionName"),
        "minSdk": uses.get("minSdkVersion"),
        "targetSdk": uses.get("targetSdkVersion"),
        "文件数": len(entries),
        "有 dex": any(e.name.endswith(".dex") for e in entries),
        "原生库": native,
        "ABI": sorted(abis),
        "已签 v1": any(e.name.upper() == "META-INF/CERT.SF" for e in entries) or
                  any(e.name.upper().endswith((".SF",)) and e.name.upper().startswith("META-INF/") for e in entries),
        "已签 v2+": _has_v2(args.apk),
    }
    if args.json:
        print(json.dumps(info, ensure_ascii=False, indent=2))
    else:
        for k, v in info.items():
            print("%s: %s" % (k, v))
    return 0


def _has_v2(path):
    with open(path, "rb") as f:
        blob = f.read()
    pos = blob.rfind(b"APK Sig Block 42")
    return pos > 0


def cmd_rename(args):
    entries = load_apk(args.apk)
    _ensure_unique(entries)
    mf = manifest_of(entries)
    raw = _inflate(mf.data) if mf.method else mf.data
    ax = AXML(raw)
    if args.package:
        old = ax.set_package(args.package)
        print("包名: %s -> %s" % (old, args.package))
    if args.version_code or args.version_name:
        ax.set_version(int(args.version_code) if args.version_code else None, args.version_name)
        print("版本号已改")
    new_manifest = ax.rebuild()
    if not _replace_entry(entries, "AndroidManifest.xml", new_manifest):
        raise ApkError("AndroidManifest.xml 替换失败")
    out = args.out or args.apk
    _write(entries, out, align=True)
    print("写出:", out)
    return 0


def cmd_align(args):
    entries = load_apk(args.apk)
    out = args.out or args.apk
    _write(entries, out, align=True)
    print("已对齐:", out)
    return 0


def cmd_sign(args):
    entries = load_apk(args.apk)
    ident = load_identity(args)
    out = args.out or args.apk
    signed = sign_entries(entries, ident, v1=not args.no_v1)
    with open(out, "wb") as f:
        f.write(signed)
    print("已签名:", out)
    return 0


def cmd_build(args):
    entries = load_apk(args.apk)
    _ensure_unique(entries)
    if args.package or args.version_code or args.version_name:
        mf = manifest_of(entries)
        raw = _inflate(mf.data) if mf.method else mf.data
        ax = AXML(raw)
        if args.package:
            old = ax.set_package(args.package)
            print("包名: %s -> %s" % (old, args.package))
        ax.set_version(int(args.version_code) if args.version_code else None, args.version_name)
        _replace_entry(entries, "AndroidManifest.xml", ax.rebuild())
    ident = load_identity(args)
    out = args.out or (os.path.splitext(args.apk)[0] + "-signed.apk")
    blob = sign_entries(entries, ident, v1=not args.no_v1)
    with open(out, "wb") as f:
        f.write(blob)
    print("写出:", out)
    return 0


def _write(entries, path, align=True):
    body, cd, cd_off = build_zip(entries, page_align_so=align)
    tail = finish_zip(body + cd, len(entries), len(cd), cd_off)
    with open(path, "wb") as f:
        f.write(tail)


def sign_entries(entries, identity, v1=True):
    entries = _strip_signature(entries)
    if v1:
        manifest = _v1_manifest(entries)
        sf = _v1_sf(manifest, schemes=(2,))
        rsa = _v1_pkcs7(identity, sf)
        for name, blob in (("META-INF/MANIFEST.MF", manifest),
                           ("META-INF/CERT.SF", sf),
                           ("META-INF/CERT.RSA", rsa)):
            entries.append(Entry(name, 8, 0, binascii.crc32(blob) & 0xFFFFFFFF,
                                 0, len(blob), b"", b"", _deflate(blob)))
            entries[-1].csize = len(entries[-1].data)
    body, cd, cd_off = build_zip(entries)
    block_off = len(body)          # 签名块插在 body 和中央目录之间
    # 算 digest 用的 EOCD 要把 CD 偏移写成签名块的位置（v2 规范），文件里真实的 EOCD 仍指向 CD
    digest = v2_digest(body, cd, finish_zip(b"", len(entries), len(cd), cd_off, sign_block_off=block_off))
    block = build_signing_block([(0x7109871A, _v2_sign(identity, digest, identity.cert))])
    eocd = finish_zip(b"", len(entries), len(cd), cd_off, sign_block_off=block_off + len(block))
    return body + block + cd + eocd


def load_identity(args):
    key = getattr(args, "key", None)
    cert = getattr(args, "cert", None)
    ks = getattr(args, "ks", None)
    if ks:
        ks_pass = getattr(args, "ks_pass", None) or os.environ.get("IPA_KEYSTORE_PASSWORD")
        key, cert = _from_keystore(ks, ks_pass, getattr(args, "ks_alias", None))
    if not key or not cert:
        # 调试签名身份在工具链 vendor 里（缺失时也支持插件/上游脚本同级的 vendor/）
        here = os.path.dirname(os.path.abspath(__file__))
        cands = []
        if os.environ.get("IPA_VENDOR"):
            cands.append(os.path.join(os.environ["IPA_VENDOR"], "android"))
        if os.environ.get("IPA_HOME"):
            cands.append(os.path.join(os.environ["IPA_HOME"], "vendor", "android"))
        cands.append(os.path.join(os.path.dirname(here), "vendor", "android"))
        found = None
        for d in cands:
            if os.path.isfile(os.path.join(d, "debug.key.pem")) and os.path.isfile(os.path.join(d, "debug.crt.pem")):
                found = d
                break
        if not found:
            raise ApkError("找不到调试签名身份 debug.key.pem / debug.crt.pem（应位于工具链 vendor/android 下；"
                           "先运行 ipa.py doctor 或任意出包命令会自动准备）")
        key = os.path.join(found, "debug.key.pem")
        cert = os.path.join(found, "debug.crt.pem")
    with open(key, "r", encoding="utf-8", errors="replace") as f:
        key_pem = f.read()
    with open(cert, "r", encoding="utf-8", errors="replace") as f:
        cert_pem = f.read()
    return Identity.from_pem(key_pem, cert_pem)


def _from_keystore(path, password, alias):
    """PKCS#12 / JKS 交给 openssl 转一下，免得自己写一遍 ASN.1 和 JKS 格式。"""
    import subprocess
    import tempfile
    if not os.path.exists(path):
        raise ApkError("找不到 keystore: " + path)
    pw = password or "android"
    tmp = tempfile.mkdtemp(prefix="apkks")
    key_out = os.path.join(tmp, "key.pem")
    cert_out = os.path.join(tmp, "cert.pem")
    try:
        subprocess.run(["openssl", "pkcs12", "-in", path, "-nodes", "-passin", "pass:" + pw,
                        "-nocerts", "-out", key_out], check=True, capture_output=True)
        subprocess.run(["openssl", "pkcs12", "-in", path, "-passin", "pass:" + pw,
                        "-nokeys", "-clcerts", "-out", cert_out], check=True, capture_output=True)
    except FileNotFoundError:
        raise ApkError("读 keystore 需要 openssl，这台机器上没有。可以改用 --key/--cert 直接给 PEM")
    except subprocess.CalledProcessError:
        raise ApkError("keystore 打不开：密码不对，或者这是 JKS 不是 PKCS#12（先用 keytool 转成 .p12）")
    return key_out, cert_out


# ---------------------------------------------------------------- 从源码编译（make / new）
#
# 这一步要真编译，就得有 JDK、build-tools、platform 的 android.jar。三样加起来三百多兆，
# 塞进 npm 包里会把包撑到五十兆上限外面，所以改成第一次用的时候下载、缓存在本地。

REPO = "https://dl.google.com/android/repository/"
BT_ZIP = {"linux": "build-tools_r34-linux.zip", "darwin": "build-tools_r34-macosx.zip",
          "windows": "build-tools_r34-windows.zip"}
PLATFORM_ZIP = "platform-33_r02.zip"
JDK_URL = ("https://api.adoptium.net/v3/binary/latest/17/ga/{os}/{arch}/jdk/hotspot/normal/eclipse")


def android_root():
    if os.environ.get("IPA_HOME"):
        base = os.environ["IPA_HOME"]
    else:
        base = os.path.join(os.path.expanduser("~"), ".ipa-toolchain")
    return os.environ.get("IPA_ANDROID_HOME") or os.path.join(base, "android")


def _exe(name):
    p = shutil.which(name)
    return p


def _plat_os():
    import platform
    s = platform.system().lower()
    return {"linux": "linux", "darwin": "macos", "windows": "windows"}.get(s, "linux")


def _plat_arch():
    import platform
    m = platform.machine().lower()
    return "aarch64" if m in ("arm64", "aarch64") else "x64"


def tools():
    """找 javac / java / d8 / aapt2 / android.jar。找不齐就返回缺哪些。"""
    root = android_root()
    java_home = os.environ.get("JAVA_HOME")
    javac = os.path.join(java_home, "bin", "javac") if java_home else None
    if not javac or not os.path.exists(javac):
        javac = os.path.join(root, "jdk", "bin", "javac")
    if not os.path.exists(javac):
        javac = _exe("javac")
    java = os.path.join(root, "jdk", "bin", "java")
    if not os.path.exists(java):
        java = _exe("java")
    bt = os.path.join(root, "build-tools")
    d8jar = os.path.join(bt, "lib", "d8.jar")
    aapt2 = os.path.join(bt, "bin", "aapt2.exe" if _plat_os() == "windows" else "aapt2")
    if not os.path.exists(aapt2):
        aapt2 = os.path.join(bt, "aapt2.exe" if _plat_os() == "windows" else "aapt2")
    if not os.path.exists(aapt2):
        aapt2 = _exe("aapt2")
    jar = os.path.join(root, "platform", "android.jar")
    return {"javac": javac, "java": java, "d8": d8jar if os.path.exists(d8jar) else None,
            "aapt2": aapt2, "jar": jar if os.path.exists(jar) else None, "root": root}


def _download(url, dest):
    import urllib.request
    tmp = dest + ".part"
    print("下载 %s" % url, file=sys.stderr)
    with urllib.request.urlopen(url, timeout=60) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        got = 0
        while True:
            buf = r.read(1 << 20)
            if not buf:
                break
            f.write(buf)
            got += len(buf)
            if total:
                pct = got * 100 // total
                if pct % 10 == 0 and pct != getattr(_download, "_last", None):
                    _download._last = pct
                    print("  %d%%" % pct, file=sys.stderr)
    os.replace(tmp, dest)


def ensure_android(allow_download=True):
    t = tools()
    missing = []
    if not t["javac"]:
        missing.append("jdk")
    if not (t["java"] and t["d8"]):
        missing.append("build-tools")
    if not t["aapt2"]:
        missing.append("build-tools")
    if not t["jar"]:
        missing.append("platform")
    if not missing:
        return t
    if not allow_download:
        raise ApkError("还缺 %s，在 %s" % ("、".join(sorted(set(missing))), t["root"]))
    root = t["root"]
    os.makedirs(root, exist_ok=True)
    if "jdk" in missing:
        url = JDK_URL.format(os=_plat_os(), arch=_plat_arch())
        z = os.path.join(root, "jdk.tar.gz")
        _download(url, z)
        print("解压 JDK", file=sys.stderr)
        import tarfile
        with tarfile.open(z) as tf:
            members = tf.getmembers()
            top = members[0].name.split("/")[0]
            for m in members:
                m.name = m.name[len(top) + 1:]
            dest = os.path.join(root, "jdk")
            left = [m for m in members if m.name]
            try:
                tf.extractall(dest, members=left, filter="data")   # py3.12 起不给 filter 会警告
            except TypeError:
                tf.extractall(dest, members=left)
        os.remove(z)
    if "build-tools" in missing:
        z = os.path.join(root, "bt.zip")
        _download(REPO + BT_ZIP.get(_plat_os(), BT_ZIP["linux"]), z)
        print("解压 build-tools", file=sys.stderr)
        import zipfile
        with zipfile.ZipFile(z) as zf:
            zf.extractall(os.path.join(root, "_bt_tmp"))
        os.remove(z)
        inner = os.path.join(root, "_bt_tmp")
        top = [d for d in os.listdir(inner) if os.path.isdir(os.path.join(inner, d))][0]
        if os.path.exists(os.path.join(root, "build-tools")):
            shutil.rmtree(os.path.join(root, "build-tools"))
        os.rename(os.path.join(inner, top), os.path.join(root, "build-tools"))
        shutil.rmtree(inner)
        for exe in ("aapt2",):
            for p in (os.path.join(root, "build-tools", exe), os.path.join(root, "build-tools", "bin", exe)):
                if os.path.exists(p):
                    os.chmod(p, 0o755)
    if "platform" in missing:
        z = os.path.join(root, "platform.zip")
        _download(REPO + PLATFORM_ZIP, z)
        print("解压 platform", file=sys.stderr)
        import zipfile
        with zipfile.ZipFile(z) as zf:
            zf.extractall(os.path.join(root, "_plat_tmp"))
        os.remove(z)
        inner = os.path.join(root, "_plat_tmp")
        top = [d for d in os.listdir(inner) if os.path.isdir(os.path.join(inner, d))][0]
        os.makedirs(os.path.join(root, "platform"), exist_ok=True)
        shutil.copy(os.path.join(inner, top, "android.jar"), os.path.join(root, "platform", "android.jar"))
        shutil.rmtree(inner)
    return tools()


def _run(cmd, cwd=None, quiet=True):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        tail = (r.stderr or r.stdout or "").strip().splitlines()[-12:]
        raise ApkError("命令失败: %s\n%s" % (" ".join(cmd[:4]), "\n".join(tail)))
    return r


def _javafiles(d):
    out = []
    for base, _, files in os.walk(d):
        for f in files:
            if f.endswith(".java"):
                out.append(os.path.join(base, f))
    return out


def cmd_make(args):
    src = os.path.abspath(args.src)
    t = ensure_android(allow_download=not args.no_download)
    if not os.path.isdir(src):
        raise ApkError("找不到源码目录: " + src)
    manifest = os.path.join(src, "AndroidManifest.xml")
    if not os.path.exists(manifest):
        raise ApkError("源码目录里没有 AndroidManifest.xml（先跑 ipa apk new 生成一个）")
    javas = _javafiles(os.path.join(src, "src")) or _javafiles(src)
    if not javas:
        raise ApkError("src/ 下没有 .java")

    work = tempfile.mkdtemp(prefix="apkmake")
    res = os.path.join(src, "res")
    flat = os.path.join(work, "res.zip")
    link_cmd = [t["aapt2"], "link", "-o", os.path.join(work, "base.apk"),
                "-I", t["jar"], "--manifest", manifest,
                "--min-sdk-version", str(args.min_sdk), "--target-sdk-version", str(args.target_sdk),
                "--version-code", str(args.version_code), "--version-name", args.version_name,
                "--java", os.path.join(work, "gen")]
    if args.package:
        link_cmd += ["--rename-manifest-package", args.package]
    if os.path.isdir(res):
        _run([t["aapt2"], "compile", "--dir", res, "-o", flat])
        link_cmd.append(flat)
    assets = os.path.join(src, "assets")
    if os.path.isdir(assets):
        link_cmd += ["-A", assets]
    os.makedirs(os.path.join(work, "gen"), exist_ok=True)
    _run(link_cmd)

    classes = os.path.join(work, "classes")
    os.makedirs(classes, exist_ok=True)
    all_java = javas + _javafiles(os.path.join(work, "gen"))
    _run([t["javac"], "-encoding", "UTF-8", "-source", "8", "-target", "8",
          "-Xlint:-options", "-bootclasspath", t["jar"], "-classpath", t["jar"],
          "-d", classes] + all_java)

    dexdir = os.path.join(work, "dex")
    os.makedirs(dexdir, exist_ok=True)
    classfiles = [os.path.join(b, f) for b, _, fs in os.walk(classes) for f in fs if f.endswith(".class")]
    _run([t["java"], "-cp", t["d8"], "com.android.tools.r8.D8", "--min-api", str(args.min_sdk),
          "--lib", t["jar"], "--output", dexdir] + classfiles)

    entries = load_apk(os.path.join(work, "base.apk"))
    with open(os.path.join(dexdir, "classes.dex"), "rb") as f:
        dex = f.read()
    entries.append(Entry("classes.dex", 8, 0, binascii.crc32(dex) & 0xFFFFFFFF, 0, len(dex),
                         b"", b"", _deflate(dex)))
    entries[-1].csize = len(entries[-1].data)
    ident = load_identity(args)
    out = args.out or os.path.join("dist", os.path.basename(src.rstrip("/\\")) + ".apk")
    os.makedirs(os.path.dirname(os.path.abspath(out)) or ".", exist_ok=True)
    blob = sign_entries(entries, ident, v1=not args.no_v1)
    with open(out, "wb") as f:
        f.write(blob)
    shutil.rmtree(work, ignore_errors=True)

    info = read_zip(blob)
    mf = [e for e in info if e.name == "AndroidManifest.xml"][0]
    raw = _inflate(mf.data) if mf.method else mf.data
    ax = AXML(raw)
    hit = ax.find_attribute("package")
    pkg = "?"
    if hit:
        _, _, raw, dtype, data = hit
        idx = raw if dtype == 0x03 else data
        pkg = ax.strings()[idx]
    print("包名: %s" % pkg)
    print("dex: %d 字节" % len(dex))
    print("写出: %s（%d 字节）" % (out, len(blob)))
    return 0


SCAFFOLD_MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="{package}">
    <application android:label="{label}" android:icon="@mipmap/ic_launcher"
                 android:theme="@android:style/Theme.Material.NoActionBar">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"""

SCAFFOLD_JAVA = """package {package};

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {{
    private int count = 0;
    private TextView hint;

    @Override
    protected void onCreate(Bundle savedInstanceState) {{
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#12131A"));
        root.setPadding(48, 48, 48, 48);

        TextView title = new TextView(this);
        title.setText("{label}");
        title.setTextColor(Color.parseColor("#EDEFF7"));
        title.setTextSize(26);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        hint = new TextView(this);
        hint.setText("点下面的按钮");
        hint.setTextColor(Color.parseColor("#8E93A8"));
        hint.setTextSize(15);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, 28, 0, 40);
        root.addView(hint);

        Button button = new Button(this);
        button.setText("点我");
        button.setOnClickListener(new View.OnClickListener() {{
            @Override
            public void onClick(View v) {{
                count++;
                hint.setText("点了 " + count + " 次");
            }}
        }});
        root.addView(button);

        setContentView(root);
    }}
}}
"""


def cmd_new(args):
    d = os.path.abspath(args.dir)
    pkg = args.package
    if not pkg:
        raise ApkError("给个包名：--package com.you.app")
    label = args.name or pkg.split(".")[-1]
    os.makedirs(os.path.join(d, "src", *pkg.split(".")), exist_ok=True)
    os.makedirs(os.path.join(d, "res", "mipmap"), exist_ok=True)
    with open(os.path.join(d, "AndroidManifest.xml"), "w", encoding="utf-8") as f:
        f.write(SCAFFOLD_MANIFEST.format(package=pkg, label=label))
    with open(os.path.join(d, "src", *pkg.split("."), "MainActivity.java"), "w", encoding="utf-8") as f:
        f.write(SCAFFOLD_JAVA.format(package=pkg, label=label))
    icon = os.path.join(d, "res", "mipmap", "ic_launcher.png")
    if args.icon:
        shutil.copy(args.icon, icon)
        print("图标: %s" % args.icon)
    else:
        _write_placeholder_icon(icon)
    print("工程建好: %s" % d)
    print("改 %s，然后 ipa apk make %s -o out.apk" % (
        os.path.join("src", *pkg.split("."), "MainActivity.java"), d))
    return 0


def _write_placeholder_icon(path):
    """没有图标时铺一张纯色 192×192 PNG，免得 aapt2 link 因为引用不到资源报错。"""
    import zlib
    w = h = 192
    row = b"\x00" + bytes([0x7C, 0x6C, 0xF6, 0xFF]) * w
    raw = zlib.compress(row * h, 9)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
           + chunk(b"IDAT", raw) + chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="apk", description="APK 查看 / 改包名 / 重签名 / 对齐")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("info", help="看包信息")
    p.add_argument("apk")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_info)

    p = sub.add_parser("rename", help="改包名 / 版本号")
    p.add_argument("apk")
    p.add_argument("--package")
    p.add_argument("--version-code")
    p.add_argument("--version-name")
    p.add_argument("-o", "--out")
    p.set_defaults(func=cmd_rename)

    p = sub.add_parser("align", help="只对齐")
    p.add_argument("apk")
    p.add_argument("-o", "--out")
    p.set_defaults(func=cmd_align)

    for name, fn, help_text in (("sign", cmd_sign, "重新签名"), ("build", cmd_build, "改包名 + 对齐 + 签名")):
        p = sub.add_parser(name, help=help_text)
        p.add_argument("apk")
        p.add_argument("-o", "--out")
        p.add_argument("--package")
        p.add_argument("--version-code")
        p.add_argument("--version-name")
        p.add_argument("--key")
        p.add_argument("--cert")
        p.add_argument("--ks")
        p.add_argument("--ks-pass")
        p.add_argument("--ks-alias")
        p.add_argument("--no-v1", action="store_true", help="只签 v2，不签 v1")
        p.set_defaults(func=fn)

    p = sub.add_parser("make", help="从 Java 源码编出 apk")
    p.add_argument("src")
    p.add_argument("-o", "--out")
    p.add_argument("--package")
    p.add_argument("--version-code", default="1")
    p.add_argument("--version-name", default="1.0")
    p.add_argument("--min-sdk", default="21")
    p.add_argument("--target-sdk", default="33")
    p.add_argument("--key")
    p.add_argument("--cert")
    p.add_argument("--ks")
    p.add_argument("--ks-pass")
    p.add_argument("--ks-alias")
    p.add_argument("--no-v1", action="store_true")
    p.add_argument("--no-download", action="store_true", help="缺工具就报错，不下载")
    p.set_defaults(func=cmd_make)

    p = sub.add_parser("new", help="生成一个能直接编译的工程骨架")
    p.add_argument("dir")
    p.add_argument("--package")
    p.add_argument("--name")
    p.add_argument("--icon")
    p.set_defaults(func=cmd_new)

    args = ap.parse_args(argv)
    try:
        return args.func(args)
    except ApkError as e:
        print("出错: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())