#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fetch and compare public documentation without replacing installed Skill files."""
import argparse
import hashlib
import json
import re
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
PAGE = 'https://jiagu.360.cn/#/global/api/center'
FEED = 'https://jiagu.360.cn/api/protect/doc'
ALLOWED_HOSTS = {'jiagu.360.cn', 's0.ssl.qhimg.com', 's1.ssl.qhimg.com', 's2.ssl.qhimg.com', 's3.ssl.qhimg.com', 's4.ssl.qhimg.com'}


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def read_public(url, timeout, data=None):
    parsed = urlparse(url)
    if parsed.scheme != 'https' or parsed.hostname not in ALLOWED_HOSTS:
        raise ValueError('Unexpected public documentation host: ' + str(parsed.hostname))
    headers = {'Accept': 'application/json, text/html, application/javascript', 'Referer': PAGE, 'User-Agent': '360TianYu-Skill-Docs/1.0'}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    request = Request(url, data=data, headers=headers, method='POST' if data is not None else 'GET')
    with urlopen(request, timeout=timeout) as response:
        final = urlparse(response.geturl())
        if final.scheme != 'https' or final.hostname not in ALLOWED_HOSTS:
            raise ValueError('Unexpected documentation redirect')
        content = response.read(8 * 1024 * 1024 + 1)
    if len(content) > 8 * 1024 * 1024:
        raise ValueError('Documentation resource exceeds the size bound')
    return content


class ScriptLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []

    def handle_starttag(self, tag, attrs):
        if tag == 'script':
            src = dict(attrs).get('src')
            if src:
                self.urls.append(urljoin(PAGE, src))


def find_common_resource(timeout):
    """Inspect text references only. Never evaluate downloaded JavaScript."""
    parser = ScriptLinks()
    parser.feed(read_public(PAGE, timeout).decode('utf-8'))
    candidates = [url for url in parser.urls if urlparse(url).hostname in ALLOWED_HOSTS and urlparse(url).path.endswith('.js')]
    for url in reversed(candidates[-3:]):
        app_text = read_public(url, timeout).decode('utf-8')
        route = re.search(r'path:\s*[\'"]/global/api/center[\'"]', app_text)
        if not route:
            continue
        segment = app_text[route.end():route.end() + 6000].split('name:', 1)[0]
        chunks = re.findall(r'__webpack_require__\.e\((\d+)\)', segment)
        if not chunks:
            raise ValueError('The public documentation build format changed; inspect the online page')
        mapping = re.search(r'"' + re.escape(chunks[-1]) + r'":"([^"]+)"', app_text)
        if not mapping:
            raise ValueError('Cannot resolve the public documentation resource')
        resource_url = urljoin(PAGE, mapping.group(1))
        content = read_public(resource_url, timeout)
        if b'getProtectDoc' not in content:
            raise ValueError('Resolved resource is not the expected documentation page')
        return {'url': resource_url, 'sha256': hashlib.sha256(content).hexdigest()}, content
    raise ValueError('Cannot locate the API center resource; inspect the online page')


def sections(snapshot):
    result = {'error': snapshot['data']['error']}
    for group in ['enc', 'sec']:
        for key, value in snapshot['data'][group].items():
            if key in {'lists', 'params'}:
                for subkey, subvalue in value.items():
                    result[f'{group}/{key}/{subkey}'] = subvalue
            else:
                result[f'{group}/{key}'] = value
    for key in set(snapshot['data']) - {'error', 'enc', 'sec'}:
        result[key] = snapshot['data'][key]
    return result


def changed_sections(previous, current):
    before, after = sections(previous), sections(current)
    return [{'section': key, 'change': 'added' if key not in before else 'removed' if key not in after else 'modified'}
            for key in sorted(set(before) | set(after))
            if key not in before or key not in after or digest(before[key]) != digest(after[key])]


def hardening_tables(snapshot):
    try:
        hardening = snapshot['data']['enc']
        types = hardening['views']['type_suffix']
        start = hardening['lists']['start']['req-params']
        platforms = hardening['params']
        tables = {f'enc/params/{platform}/{title}': rows
                  for platform, topics in platforms.items() for title, rows in topics.items()}
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError('Unexpected hardening documentation format; inspect the API center') from error
    if not types or not start or not tables:
        raise ValueError('Incomplete hardening documentation; inspect the API center')
    tables = {'enc/views/type_suffix': types, 'enc/lists/start/req-params': start, **tables}
    for title, rows in tables.items():
        if not isinstance(rows, list) or any(not isinstance(row, dict) or not isinstance(row.get('name'), str)
                                            or not row['name'].strip() for row in rows):
            raise ValueError(f'Invalid hardening rows in {title}; inspect the API center')
        if len({row['name'] for row in rows}) != len(rows):
            raise ValueError(f'Duplicate hardening field names in {title}; inspect the API center')
    return tables


def changed_hardening_fields(before, after):
    changes = []
    for table in sorted(before.keys() | after.keys()):
        old_rows = {row['name']: row for row in before.get(table, [])}
        new_rows = {row['name']: row for row in after.get(table, [])}
        for name in sorted(old_rows.keys() | new_rows.keys()):
            old, new = old_rows.get(name), new_rows.get(name)
            if old == new:
                continue
            change = {'table': table, 'field': name, 'previous': old, 'current': new}
            if old is None:
                change['change'] = 'added'
            elif new is None:
                change['change'] = 'removed'
            else:
                change['change'] = 'modified'
                change['changed_properties'] = sorted(
                    key for key in old.keys() | new.keys() if key not in old or key not in new or old[key] != new[key]
                )
            changes.append(change)
    return changes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True, help='New or empty candidate directory outside the installed Skill')
    parser.add_argument('--timeout', type=float, default=25)
    parser.add_argument('--hardening', action='store_true', help='Compare only the public hardening tables for parameter selection')
    args = parser.parse_args()
    output = args.output.resolve()
    if output == ROOT or ROOT in output.parents:
        parser.error('Candidate output must be outside the installed Skill')
    if output.exists() and (not output.is_dir() or any(output.iterdir())):
        parser.error('Candidate output must be a new or empty directory')
    if args.timeout <= 0 or args.timeout > 60:
        parser.error('Timeout must be greater than 0 and at most 60 seconds')
    previous = json.loads((ROOT / 'sources/openapi.json').read_text(encoding='utf-8'))
    origin = json.loads((ROOT / 'sources/origin.json').read_text(encoding='utf-8'))
    snapshot = json.loads(read_public(FEED, args.timeout, b'{}'))
    required_sections = {'enc'} if args.hardening else {'enc', 'sec', 'error'}
    if (not isinstance(snapshot, dict) or snapshot.get('errCode') != 0
            or not isinstance(snapshot.get('data'), dict) or not required_sections <= snapshot['data'].keys()):
        raise ValueError('Public documentation feed unavailable or format changed')
    report = {'source_url': PAGE, 'data_source': FEED, 'checked_at_utc': datetime.now(timezone.utc).isoformat(),
              'installed_checked_at': origin['checked_at'], 'installed_files_modified': False}
    if args.hardening:
        filename = 'hardening.json'
        contents = hardening_tables(snapshot)
        report['hardening_changes'] = changed_hardening_fields(hardening_tables(previous), contents)
    else:
        filename = 'openapi.json'
        contents = snapshot
        report.update(snapshot_changed=digest(previous) != digest(snapshot),
                      changed_sections=changed_sections(previous, snapshot), common_check_complete=False)
    output.mkdir(parents=True, exist_ok=True)
    (output / filename).write_text(json.dumps(contents, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    if not args.hardening:
        try:
            current, content = find_common_resource(args.timeout)
            report.update({'common_check_complete': True, 'common_page_changed': current['sha256'] != origin['common_page_resource']['sha256'], 'common_page_resource': current})
            (output / 'api-center-page.js').write_bytes(content)
        except Exception as error:
            report['common_check_error'] = f'{type(error).__name__}: {error}'
    (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'candidate_directory': str(output), **report}, ensure_ascii=False))
    if not args.hardening and not report['common_check_complete']:
        raise SystemExit(2)


if __name__ == '__main__':
    main()
