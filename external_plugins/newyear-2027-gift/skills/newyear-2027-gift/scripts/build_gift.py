#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
2027 跨年星河礼物与无边框桌面摆件 · 确定性构建与自检脚本 (v2.0)
- 自动注入自定义昵称 / 落款 / 祝福 / 照片 / 孔明灯愿望 / 桌搭参数
- 自动配置离线 21 点手势骨骼库 (libs/hands/)：优先复用本机缓存，缺失时自动从国内 npmmirror 镜像拉取并生成离线资产包，双击 file:// 零报错开启手势
- 自动校验输出 HTML 语法与关键资产完整性
"""

import argparse
import base64
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request

IMG_EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.bmp'}
NPMMIRROR_HANDS_TGZ = 'https://registry.npmmirror.com/@mediapipe/hands/-/hands-0.4.1675469240.tgz'
OFFLINE_PACK_FILES = [
    ('hands_solution_packed_assets_loader.js', 'application/javascript'),
    ('hands_solution_simd_wasm_bin.js', 'application/javascript'),
    ('hands.binarypb', 'application/octet-stream'),
    ('hand_landmark_lite.tflite', 'application/octet-stream'),
    ('hands_solution_packed_assets.data', 'application/octet-stream'),
    ('hands_solution_simd_wasm_bin.wasm', 'application/wasm'),
]
REQUIRED_HANDS_FILES = ['hands.js'] + [x[0] for x in OFFLINE_PACK_FILES]


def compress_photo_4x5(img_path: str) -> str:
    """将任意图片居中裁切为 4:5 (720x900) 并编码为轻量 JPEG Data URI。"""
    try:
        from PIL import Image, ImageOps
    except ImportError:
        raise RuntimeError('处理自定义照片需要 Pillow 库，请先执行: pip install pillow')

    im = Image.open(img_path)
    im = ImageOps.exif_transpose(im).convert('RGB')
    w, h = im.size
    target_ratio = 4.0 / 5.0
    if (w / float(h)) > target_ratio:
        nw = int(h * target_ratio)
        left = (w - nw) // 2
        im = im.crop((left, 0, left + nw, h))
    else:
        nh = int(w / target_ratio)
        top = (h - nh) // 2
        im = im.crop((0, top, w, top + nh))
    im = im.resize((720, 900), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format='JPEG', quality=82, optimize=True)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode('ascii')


def collect_photo_paths(photos_arg: str):
    if not photos_arg:
        return []
    paths = []
    for item in [x.strip() for x in photos_arg.split(',') if x.strip()]:
        if os.path.isdir(item):
            for fn in sorted(os.listdir(item)):
                full = os.path.join(item, fn)
                if os.path.isfile(full) and os.path.splitext(fn)[1].lower() in IMG_EXTS:
                    paths.append(full)
        elif os.path.isfile(item) and os.path.splitext(item)[1].lower() in IMG_EXTS:
            paths.append(item)
    return paths[:6]


def sync_photos_folder(out_dir: str, template_html: str, explicit_paths):
    """在输出目录创建「我的照片」文件夹：
    - 若传入 --photos：复制用户照片进「我的照片」并返回压缩后的 Data URI 列表；
    - 否则若「我的照片」里已放入用户自己的图片（非 示例- 开头）：自动读取并嵌入；
    - 否则：从母版内置的 6 张跨年电影示例图解包写入「我的照片」并附使用说明（零增加 Skill 体积）。
    """
    photos_dir = os.path.join(out_dir, '我的照片')
    os.makedirs(photos_dir, exist_ok=True)
    readme_path = os.path.join(photos_dir, '放照片说明.txt')
    if not os.path.isfile(readme_path):
        open(readme_path, 'w', encoding='utf-8').write(
            '【怎么换上你自己的照片（两种超简单方法）】\n'
            '方法 1（最快）：直接双击外面的「2027跨年烟花礼物-直接点开.html」，点左下角「📷 换照片」或右上角「🎁 定制送人 → 📂 导文件夹」，选中本文件夹即可 1 秒替换！\n'
            '方法 2（自动打包进微信单文件）：把你想放的 1~6 张照片（jpg/png/webp）放进本文件夹（可删掉示例图），再让 AI 重新运行一次技能，就会自动打包进发给朋友的微信单文件里。\n'
        )

    if explicit_paths:
        copied = []
        for idx, src in enumerate(explicit_paths, 1):
            ext = os.path.splitext(src)[1].lower() or '.jpg'
            dst = os.path.join(photos_dir, f'照片-{idx:02d}{ext}')
            if os.path.abspath(src) != os.path.abspath(dst):
                shutil.copy2(src, dst)
            copied.append(dst)
        print(f'[OK] 已同步 {len(copied)} 张自定义照片至: {photos_dir}')
        return [compress_photo_4x5(p) for p in copied]

    # 检测文件夹内是否已有用户自己放入的非示例照片
    existing_imgs = [
        os.path.join(photos_dir, fn)
        for fn in sorted(os.listdir(photos_dir))
        if os.path.isfile(os.path.join(photos_dir, fn)) and os.path.splitext(fn)[1].lower() in IMG_EXTS
    ]
    user_imgs = [p for p in existing_imgs if not os.path.basename(p).startswith('示例-')]
    if user_imgs:
        picked = user_imgs[:6]
        print(f'[OK] 自动检测到「我的照片」文件夹内 {len(picked)} 张自定义照片，已自动嵌入')
        return [compress_photo_4x5(p) for p in picked]

    # 若文件夹内还没有图片，从母版 #defaultPhotos 导出 6 张跨年示例图（方便用户直观看到比例和替换位置）
    if not existing_imgs:
        m = re.search(r'<script[^>]*id="defaultPhotos"[^>]*>([\s\S]*?)</script>', template_html)
        if m:
            try:
                arr = json.loads(m.group(1) or '[]')
                names = ['示例-01-海边金色烟花.jpg', '示例-02-冬夜暖灯热可可.jpg', '示例-03-日照金山.jpg',
                         '示例-04-深夜暖灯书桌.jpg', '示例-05-星空孔明灯.jpg', '示例-06-天台跨年碰杯.jpg']
                for i, uri in enumerate(arr[:6]):
                    if isinstance(uri, str) and ',' in uri:
                        raw = base64.b64decode(uri.split(',', 1)[1])
                        open(os.path.join(photos_dir, names[i]), 'wb').write(raw)
            except Exception:
                pass
    print(f'[OK] 已创建照片文件夹（含 6 张示例图与说明）: {photos_dir}')
    return []


def build_offline_assets_js(hands_dir: str):
    """根据 libs/hands/ 里的 6 个核心脚本与模型文件生成 file:// 专用离线资产包。"""
    out = {}
    for name, mime in OFFLINE_PACK_FILES:
        p = os.path.join(hands_dir, name)
        if not os.path.isfile(p):
            raise FileNotFoundError(f'缺少离线手势组件: {p}')
        raw = open(p, 'rb').read()
        out[name] = [mime, base64.b64encode(raw).decode('ascii')]
    dest = os.path.join(hands_dir, 'hands-offline-assets.js')
    with open(dest, 'w', encoding='utf-8') as f:
        f.write('window.__HANDS_OFFLINE_ASSETS__=')
        json.dump(out, f, separators=(',', ':'))
        f.write(';\n')


def has_complete_hands(d: str) -> bool:
    if not d or not os.path.isdir(d):
        return False
    return all(os.path.isfile(os.path.join(d, fn)) for fn in REQUIRED_HANDS_FILES)


def get_cache_hands_dir() -> str:
    base = os.environ.get('LOCALAPPDATA') or os.path.expanduser('~')
    return os.path.join(base, '2027NewYearHandsCache')


def ensure_offline_hands(out_dir: str, skill_dir: str, explicit_hands_dir: str = ''):
    """自动在输出目录配齐 libs/hands/（含 hands.js 与 hands-offline-assets.js），确保双击 HTML 直接开启 21 点骨骼手势。"""
    dst_hands = os.path.join(out_dir, 'libs', 'hands')
    os.makedirs(dst_hands, exist_ok=True)

    cache_dir = get_cache_hands_dir()
    candidates = [
        explicit_hands_dir,
        os.path.join(os.path.dirname(out_dir), 'libs', 'hands'),
        os.path.join(os.getcwd(), 'libs', 'hands'),
        os.path.join(skill_dir, 'assets', 'hands'),
        cache_dir,
    ]

    src_found = next((c for c in candidates if has_complete_hands(c)), None)

    if not src_found:
        print(f'[INFO] 本地未找到离线手势库，正在从国内 npmmirror 镜像自动拉取并缓存…')
        os.makedirs(cache_dir, exist_ok=True)
        req = urllib.request.Request(NPMMIRROR_HANDS_TGZ, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=45) as resp:
            tgz_bytes = resp.read()
        with tarfile.open(fileobj=io.BytesIO(tgz_bytes), mode='r:gz') as tf:
            wanted = set(REQUIRED_HANDS_FILES)
            for member in tf.getmembers():
                base_name = os.path.basename(member.name)
                if base_name in wanted and member.isfile():
                    data = tf.extractfile(member).read()
                    with open(os.path.join(cache_dir, base_name), 'wb') as out_f:
                        out_f.write(data)
        if not has_complete_hands(cache_dir):
            raise RuntimeError('自动拉取手势模型库不完整，请检查网络连接或手动传入 --hands-dir')
        build_offline_assets_js(cache_dir)
        src_found = cache_dir
        print(f'[OK] 已从国内镜像完成离线手势库构建并缓存至: {cache_dir}')

    # 复制所需文件到输出目录
    for fn in REQUIRED_HANDS_FILES:
        shutil.copy2(os.path.join(src_found, fn), os.path.join(dst_hands, fn))

    pack_src = os.path.join(src_found, 'hands-offline-assets.js')
    pack_dst = os.path.join(dst_hands, 'hands-offline-assets.js')
    if os.path.isfile(pack_src) and os.path.getsize(pack_src) > 10_000_000:
        shutil.copy2(pack_src, pack_dst)
    else:
        build_offline_assets_js(dst_hands)

    # 同步写一份到本机缓存方便下次 0.1 秒秒出
    if os.path.abspath(src_found) != os.path.abspath(cache_dir) and not os.path.isfile(os.path.join(cache_dir, 'hands-offline-assets.js')):
        try:
            os.makedirs(cache_dir, exist_ok=True)
            for fn in REQUIRED_HANDS_FILES + ['hands-offline-assets.js']:
                shutil.copy2(os.path.join(dst_hands, fn), os.path.join(cache_dir, fn))
        except Exception:
            pass

    if not (os.path.isfile(os.path.join(dst_hands, 'hands.js')) and os.path.isfile(pack_dst) and os.path.getsize(pack_dst) > 10_000_000):
        raise RuntimeError('输出目录离线手势资产包校验失败')
    print(f'[OK] 已配齐离线 21 点骨骼手势库: {dst_hands}')


def inject_html(template_html: str, cfg: dict, title: str = '', readonly: bool = False) -> str:
    payload = dict(cfg)
    if readonly:
        payload['readonly'] = True
    else:
        payload.pop('readonly', None)
    cfg_json = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
    new_tag = '<script type="application/json" id="giftConfig">' + cfg_json + '</script>'
    out, n = re.subn(r'<script[^>]*id="giftConfig"[^>]*>[\s\S]*?</script>', lambda _: new_tag, template_html, count=1)
    if n != 1:
        raise RuntimeError('母版缺少 id="giftConfig" 配置占位符')
    # 若收礼人单文件已传入自定义照片，剥离内置示例图以进一步瘦身
    if readonly and payload.get('photos'):
        out = re.sub(
            r'<script[^>]*id="defaultPhotos"[^>]*>[\s\S]*?</script>',
            '<script type="application/json" id="defaultPhotos">[]</script>',
            out, count=1
        )
    if readonly:
        out, _ = re.subn(r'<body(?=[ >])', '<body data-gift="1"', out, count=1)
    if title:
        safe_title = re.sub(r'[<>&]', '', title).strip()
        out, _ = re.subn(r'<title>[\s\S]*?</title>', lambda _: f'<title>{safe_title}</title>', out, count=1)
    return out


def verify_html_js(html_path: str):
    html = open(html_path, encoding='utf-8').read()
    scripts = re.findall(r'<script(?![^>]*application/json)[^>]*>([\s\S]*?)</script>', html)
    if not scripts:
        raise RuntimeError(f'{html_path} 未检测到可执行脚本块')
    if shutil.which('node'):
        for idx, sc in enumerate(scripts):
            with tempfile.NamedTemporaryFile('w', suffix='.js', delete=False, encoding='utf-8') as f:
                f.write(sc)
                tmp = f.name
            try:
                r = subprocess.run(['node', '--check', tmp], capture_output=True, text=True)
                if r.returncode != 0:
                    raise RuntimeError(f'{html_path} 脚本块 {idx} 语法报错: {r.stderr.strip()}')
            finally:
                os.unlink(tmp)
    m = re.search(r'<script[^>]*id="giftConfig"[^>]*>([\s\S]*?)</script>', html)
    if not m:
        raise RuntimeError(f'{html_path} 缺少 giftConfig')
    json.loads(m.group(1))


def configure_desk_widget(src_dir: str, dst_dir: str, skin: str, start_time: str, off_time: str, opacity: int, bg_alpha: int):
    os.makedirs(dst_dir, exist_ok=True)
    for fn in ('widget-host.ps1', '点我启动2027桌面摆件.vbs', '2027跨年桌面摆件.html'):
        src = os.path.join(src_dir, fn)
        if not os.path.isfile(src):
            raise RuntimeError(f'桌面摆件母版缺失文件: {src}')
        shutil.copy2(src, os.path.join(dst_dir, fn))

    ps1_path = os.path.join(dst_dir, 'widget-host.ps1')
    ps1 = open(ps1_path, 'r', encoding='utf-8-sig').read()
    ps1 = re.sub(r"skin\s*=\s*'[^']*'", f"skin      = '{skin}'", ps1, count=1)
    ps1 = re.sub(r"opacity\s*=\s*\d+", f"opacity   = {max(30, min(100, opacity))}", ps1, count=1)
    ps1 = re.sub(r"bgAlpha\s*=\s*\d+", f"bgAlpha   = {max(15, min(98, bg_alpha))}", ps1, count=1)
    ps1 = re.sub(r"startTime\s*=\s*'[^']*'", f"startTime = '{start_time}'", ps1, count=1)
    ps1 = re.sub(r"offTime\s*=\s*'[^']*'", f"offTime   = '{off_time}'", ps1, count=1)
    open(ps1_path, 'w', encoding='utf-8-sig').write(ps1)

    web_path = os.path.join(dst_dir, '2027跨年桌面摆件.html')
    web = open(web_path, 'r', encoding='utf-8').read()
    web = web.replace("store.get('w27.skin', 'gold')", f"store.get('w27.skin', '{skin}')")
    web = web.replace("store.get('w27.start', '09:00')", f"store.get('w27.start', '{start_time}')")
    web = web.replace("store.get('w27.off', '18:00')", f"store.get('w27.off', '{off_time}')")
    open(web_path, 'w', encoding='utf-8').write(web)


def main():
    parser = argparse.ArgumentParser(description='一键构建 2027 跨年星河礼物与无边框桌面摆件')
    parser.add_argument('--out', default='./2027跨年专属成品', help='输出目录')
    parser.add_argument('--name', default='', help='收件人昵称（最多12字）')
    parser.add_argument('--sign', default='', help='落款（最多16字）')
    parser.add_argument('--blessing', default='', help='祝福语（最多60字）')
    parser.add_argument('--word', default='', help='专属3D烟花大字（最多8字）')
    parser.add_argument('--photos', default='', help='照片文件夹或逗号分隔的图片路径（最多6张）')
    parser.add_argument('--lanterns', default='', help='孔明灯愿望，逗号分隔（最多6条）')
    parser.add_argument('--skin', default='gold', choices=['gold', 'aurora', 'cyber'], help='桌面摆件皮肤')
    parser.add_argument('--start-time', default='09:00', help='上班时间 HH:MM')
    parser.add_argument('--off-time', default='18:00', help='下班时间 HH:MM')
    parser.add_argument('--opacity', type=int, default=96, help='桌面摆件整体透明度 30-100')
    parser.add_argument('--bg-alpha', type=int, default=78, help='桌面摆件背景浓度 15-98')
    parser.add_argument('--hands-dir', default='', help='可选：指定本地离线 libs/hands 目录')
    parser.add_argument('--skip-hands', action='store_true', help='跳过离线手势库配置')
    parser.add_argument('--no-desk', action='store_true', help='跳过生成 Windows 桌面摆件')
    args = parser.parse_args()

    skill_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    tpl_html_path = os.path.join(skill_dir, 'templates', 'gift-template.html')
    tpl_desk_dir = os.path.join(skill_dir, 'templates', 'desk-widget')

    if not os.path.isfile(tpl_html_path):
        raise FileNotFoundError(f'缺少跨年礼物母版: {tpl_html_path}')

    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)

    template_html = open(tpl_html_path, 'r', encoding='utf-8').read()
    explicit_paths = collect_photo_paths(args.photos)
    custom_photos = sync_photos_folder(out_dir, template_html, explicit_paths)
    lanterns = [x.strip()[:16] for x in args.lanterns.split(',') if x.strip()][:6] if args.lanterns else []

    # 注意：未传 --photos 时 photos 留空数组，让页面自动展示内置 6 张电影示例图，同时用户点「定制送人」可零阻力一键上传替换！
    cfg = {
        'name': args.name.strip()[:12],
        'sign': args.sign.strip()[:16],
        'blessing': args.blessing.strip()[:60],
        'word': (args.word.strip() or args.name.strip())[:8],
        'photos': custom_photos,
        'lanterns': lanterns,
    }

    # 1. 生成主互动版（可随时修改照片文案、支持电脑端 21 点手势骨骼）
    main_html_path = os.path.join(out_dir, '2027跨年烟花礼物-直接点开.html')
    main_html = inject_html(template_html, cfg, title='2027 跨年星河礼物', readonly=False)
    open(main_html_path, 'w', encoding='utf-8').write(main_html)
    verify_html_js(main_html_path)
    print(f'[OK] 生成主互动版: {main_html_path} ({os.path.getsize(main_html_path):,} bytes)')

    # 2. 若填写了收件人昵称，同步生成可直接微信发送的纯单文件收礼版
    if cfg['name']:
        safe_name = re.sub(r'[\\/:*?"<>|\r\n]+', '', cfg['name'])[:20] or 'TA'
        gift_html_path = os.path.join(out_dir, f'给{safe_name}的2027跨年星河.html')
        gift_html = inject_html(template_html, cfg, title=f'给{safe_name}的2027跨年星河', readonly=True)
        open(gift_html_path, 'w', encoding='utf-8').write(gift_html)
        verify_html_js(gift_html_path)
        print(f'[OK] 生成微信单文件收礼版: {gift_html_path} ({os.path.getsize(gift_html_path):,} bytes)')

    # 3. 自动配齐离线 21 点骨骼手势库（libs/hands/）
    if not args.skip_hands:
        ensure_offline_hands(out_dir, skill_dir, args.hands_dir)

    # 4. 生成分离版 Windows 真无边框桌面摆件
    if not args.no_desk:
        desk_out = os.path.join(out_dir, '2027桌面摆件')
        configure_desk_widget(
            tpl_desk_dir, desk_out,
            skin=args.skin, start_time=args.start_time, off_time=args.off_time,
            opacity=args.opacity, bg_alpha=args.bg_alpha
        )
        print(f'[OK] 生成无边框桌面摆件套件: {desk_out}')

    print('ALL_CHECKS_PASSED')


if __name__ == '__main__':
    main()
