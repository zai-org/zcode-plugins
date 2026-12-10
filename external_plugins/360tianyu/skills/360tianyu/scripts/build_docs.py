#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Render all public business documentation offline; --check never writes files."""
import argparse
import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = 'https://jiagu.360.cn/#/global/api/center'
GROUPS = {'enc': 'hardening', 'sec': 'detection'}
NAMES = {'download': 'download', 'details-risk': 'risk'}
COMPLIANCE_FIELD = 'Compliance'
PARAM_FILES = {
    'APK应用（apk）加固参数': 'android-apk',
    'AAB应用（aab）加固参数': 'android-aab',
    '安卓SDK（sdk）加固参数': 'android-sdk',
    'APK插件（plug）加固参数': 'android-plug',
    '鸿蒙应用（hap，app）加固参数': 'harmony-hap-app',
    '鸿蒙应用（next）加固参数': 'harmony-next',
    'H5（standard）加固参数': 'h5-standard',
    '小程序（mini）加固参数': 'h5-mini',
    'iOS（ipa）加固参数': 'ios-ipa',
    'JAVA（jar）加固参数': 'java-jar',
}
SCHEMA_NAMES = {
    'BasicAppInfo': ('basic', '基础信息'),
    'AppAuthority': ('permissions', '权限与隐私描述'),
    'Certificate': ('certificate', '证书与 Entitlements'),
    'ThirdSDK': ('sdk', '第三方 SDK'),
    'urls': ('urls', 'URL 列表'),
    'Vuls': ('risks', '漏洞与风险'),
}
TITLE_CORRECTIONS = {
    "加固上传": "加固文件上传",
    "加固启动": "启动加固任务",
    "加固状态": "查询加固任务状态",
    "加固详情": "查询加固任务详情",
    "加固下载": "下载加固产物",
    "创建详情AI解读任务": "创建检测详情 AI 解读任务",
    "查询详情AI解读状态": "查询检测详情 AI 解读任务状态",
    "查询详情AI解读结果": "查询检测详情 AI 解读结果",
    "查询扫描详情（检测数据仅展示风险项）": "查询扫描详情（仅风险项）",
    "JAVA（jar）加固参数": "Java（jar）加固参数"
}
DESCRIPTION_CORRECTIONS = {
    "开启剪切板保护功能": "开启剪贴板保护功能",
    "开启进入后台模糊功能": "开启应用进入后台时的界面模糊功能",
    "SO保护（多个文件逗号分隔）": "SO 保护（多个文件名以逗号分隔）",
    "SO防盗用（多个文件逗号分隔）": "SO 防盗用（多个文件名以逗号分隔）",
    "SDK防盗用（多个文件逗号分隔）": "SDK 防盗用（多个文件名以逗号分隔）",
    "SO防盗用包名称（当选择so防盗用必须指定包名,多个名称逗号分隔）": "SO 防盗用包名（选择 SO 防盗用时必须指定包名，多个包名以逗号分隔）",
    "AI解读分析Id。后续查询状态结果接口中的{analysisId}参数": "AI 解读分析 ID，用作后续状态查询和结果查询接口中的 {analysisId} 参数",
    "启用域名锁定。域名填写方式和支持情况请参": "上传域名配置文件，将 JavaScript 的运行范围限制在指定域名",
    "是否允许调试附加（get-task-allow）": "是否允许调试器附加（get-task-allow）",
    "应用名称（手机页面展示名称）": "应用名称（手机界面显示的名称）",
    "隐私权限描述说明（AppAuthority类型下其他des字段同理）": "隐私权限描述（AppAuthority 类型下的其他 des 字段同理）",
    "风险等级 1低 2中 3高": "风险等级：1=低、2=中、3=高",
    "ai解读": "AI 解读",
    "文件md5": "文件 MD5",
    "应用md5": "应用 MD5",
    "源包MD5": "源包 MD5",
    "待上传文件的MD5": "待上传文件的 MD5",
    "上传文件的MD5": "上传文件的 MD5",
    "应用SHA1哈希值": "应用的 SHA-1 哈希值",
    "应用SHA256哈希值": "应用的 SHA-256 哈希值",
    "是否由Xcode管理": "是否由 Xcode 管理",
    "是否启用Beta测试报告": "是否启用 Beta 测试报告",
    "下载pdf文件类型应用报告": "下载 PDF 格式的应用报告",
    "下载doc文件类型应用报告": "下载 DOC 格式的应用报告",
    "下载markdown文件类型应用报告": "下载 Markdown 格式的应用报告",
    "状态码\n1：\"队列中\"\n2：\"加固中\"\n3：\"加固成功\n4：\"加固失败": "状态码\n1：队列中\n2：加固中\n3：加固成功\n4：加固失败",
    "状态码\n1：\"队列中\"\n2：\"扫描中\"\n3：\"扫描成功\"\n4：\"扫描失败\"\n5：\"报告生成中\"\n6：\"报告生成失败\"": "状态码\n1：队列中\n2：扫描中\n3：扫描成功\n4：扫描失败\n5：报告生成中\n6：报告生成失败"
}
TOKEN_RECOVERY_NOTE = "启动返回 `100352` 时，按 [上传凭证失效后的恢复](../workflows.md#上传凭证失效后的恢复) 处理。"
UPLOAD_TOKEN_NOTE = "上传后尽快启动。API 中心暂未说明 `token` 的有效期或重复使用规则。" + TOKEN_RECOVERY_NOTE
NOTES = {
    "enc/upload": (
        "为新任务上传应用前，先完成 [加固参数核对](parameter-review.md) 并确定用户选项。上传前计算文件的 MD5 值。"
        "返回的 `data.token` 用于 [启动加固任务](start.md)，仅在受控执行上下文中与本次文件及产品分类关联保留。"
        "示例中的文件名、摘要和 token 仅用于演示。\n\n"
        + UPLOAD_TOKEN_NOTE
    ),
    "enc/start": (
        "选择和提交参数前，按 [加固参数核对](parameter-review.md) 使用官网当前定义。已选功能有变动时，先等用户明确决定。"
        "\n\n本地表中的 `name/packages/version` 标为可选，说明列要求 **H5、SDK、PLUG 类型必须填写**。"
        "`-` 是参数分组占位符，不作为字段发送。只加载当前子类型的 [平台参数](index.md)。文件上传字段也参与签名。"
        "文档仅给出 `callback` 地址字段，未定义回调的 HTTP 方法、消息内容或验签协议。缺少这些定义时，使用 [状态查询](status.md)。"
        "提交前按 [任务报告规则](../task-report.md) 将最终参数按业务步骤写入本任务唯一报告的“任务过程”，不记录具体调用接口或请求地址，并按参数定义解释功能状态。取得 `data.taskId` 后更新同一报告。\n\n"
        + TOKEN_RECOVERY_NOTE
    ),
    "enc/status": "将状态值转换为字符串后比较：`1=队列中`、`2=加固中`、`3=加固成功`、`4=加固失败`。加固成功后 [下载产物](download.md)，失败时查询 [详情](details.md) 中的 `error`。遇到未知状态值时，保留原值并核实。",
    "enc/details": "用于核对输入应用的身份信息、源包 MD5、任务时间及失败原因。`error` 在原表中标为必填，但仍需按实际响应处理。示例中的 MD5 含非十六进制字符，仅用于展示，不能作为有效摘要使用。任务状态按 [加固状态](status.md) 解释。",
    "enc/download": "通过带公共认证头的 GET 请求下载产物，调用成功时返回**文件流**。`type`、`suffix`、`taskId` 必须与原任务一致。失败响应可能是 JSON 业务错误，须先检查响应再保存文件。文件完整性、签名与运行验证见 [执行规则](../workflows.md)。",
    "sec/upload": (
        "原表中的“加固凭证”字段 `data.token` 用于 [启动扫描](start.md)。将其与本次文件及检测分类关联，仅在受控执行上下文中保留原值。文件 MD5 写入同一任务报告。\n\n"
        + UPLOAD_TOKEN_NOTE
    ),
    "sec/start": (
        "`name/packages/version` 的说明要求 H5、SDK 类型必须填写。目前 [检测类型表](index.md) 只列出 Android 和 iOS，提交 SDK 时填写这三个字段。"
        "回调协议未定义时，使用 [状态查询](status.md)。"
        "提交前按 [任务报告规则](../task-report.md) 将实际参数按业务步骤写入本任务唯一报告的“任务过程”。"
        "取得 `taskId` 后更新同一文件，参数表单列功能状态，不记录具体调用接口与请求地址。\n\n"
        + TOKEN_RECOVERY_NOTE
    ),
    "sec/status": "状态值：`1=队列中`、`2=扫描中`、`3=扫描成功`、`4=扫描失败`、`5=报告生成中`、`6=报告生成失败`。状态为 3 时，仍需分别判断检测结论与报告是否可用；状态为 5 时继续按等待上限查询；状态为 6 时记录报告生成失败。检测数据可通过 [全量详情](details.md) 或 [风险项](risk.md) 获取；报告请求返回 `100503` 时，表示检测尚未完成。",
    "sec/details": (
        "接口简表将 `data.detail` 标为 String，[平台响应字段表](schemas/index.md) 和示例使用 Object。"
        "按 [扫描响应处理](interpretation.md#扫描响应处理) 在执行工具中筛选本次所需字段，再交给 Agent 解读。"
        "成功响应示例省略了 `error` 字段。仅需要风险项时，优先调用 [风险项接口](risk.md)。"
    ),
    "sec/details-risk": "此接口使用 **v3**，仅返回风险项。不要替换为 v2 路径，也不要将未返回的条目自行补为安全项。响应的外层结构与全量详情类似，字段参照 [响应索引](schemas/index.md)。执行工具先按 [扫描响应处理](interpretation.md#扫描响应处理) 筛选字段，再按 [风险解读规则](interpretation.md) 判断风险。",
    "sec/download": "`ext` 仅取概览列出的 `pdf/doc/md`，调用成功时返回**文件流**。原文的响应 Content-Type 使用了 Android 应用包的 MIME 类型，不能据此将报告保存为 APK；应按实际文件格式验证。扫描状态为 4 或 6 时，分别表示扫描失败或报告生成失败；返回 `100503` 时继续等待。不要为获取报告而重新启动扫描。下载中间文件放入本次任务的临时目录，必要内容按 [单份任务报告规则](../task-report.md#结果与平台报告的合并) 合并，不另交付第二份长期报告。",
    "sec/ai-start": "HTTP 方法为 **POST**，无附加业务字段，请求体为空。原 curl 示例未指定 `--request` 或 `--data`，直接运行将发送 GET 请求；客户端应显式指定 POST 并重新计算签名。`100508` 表示已受理或正在处理。字段表说明根级 `data` 是 analysisId 字符串，但响应示例将 UUID 写成 `{UUID}`，不符合 JSON 语法。以实际响应为准保存分析 ID，不将其解析为 `data.data`。取得真实 analysisId 后 [查询状态](ai-status.md)。",
    "sec/ai-status": "使用原 taskId 与 analysisId 查询。`100508` 表示处理中，`100509` 表示分析 ID 不存在，`100510` 表示处理失败；不套用扫描任务的 1–6 状态枚举。文档未给出完整的成功状态结构，仍须通过 [结果接口](ai-details.md) 核实是否已取得所需解读内容，不自行推断未定义的状态字段。",
    "sec/ai-details": "HTTP 方法为 **POST**。虽然操作名称为查询，且原 curl 示例未指定 HTTP 方法，客户端仍须显式使用 POST、保持空请求体并重新计算签名。响应在扫描详情结构中提供 AI 解读，执行工具按 [扫描响应处理](interpretation.md#扫描响应处理) 筛选本次需要的字段，再参考 [响应索引](schemas/index.md) 中的 `aiAgent` 解读。该字段为空时，不能认定已取得解读内容。原字段表和示例未给出完整、独立的 AI 任务终态定义，不自行添加状态枚举。"
}


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def pointer(*parts):
    return '/' + '/'.join(str(p).replace('~', '~0').replace('/', '~1') for p in parts)


def leaves(value, path=''):
    if isinstance(value, dict) and value:
        for key, child in value.items():
            yield from leaves(child, path + pointer(key))
    elif isinstance(value, list) and value:
        for i, child in enumerate(value):
            yield from leaves(child, path + pointer(i))
    else:
        yield path


def cell(value):
    if isinstance(value, (dict, list)):
        value = json.dumps(value, ensure_ascii=False)
    return str(value).replace('|', '&#124;').replace('\r\n', '\n').replace('\n', '<br>')


def proofread_description(value):
    """Edit explanatory prose only; preserve source data and wire-level values."""
    if not isinstance(value, str):
        return value
    value = DESCRIPTION_CORRECTIONS.get(value, value)
    return (value.replace('确保生成相有效配置', '确保生成有效配置')
            .replace('联系&排查', '请联系服务方排查')
            .replace('hybird(混合模式)', 'hybrid（混合模式）')
            .replace('部分适用H5 APK和 H5 IPA', '部分适用于 H5 APK 和 H5 IPA'))


def table(rows, label_overrides=None):
    if not rows or all(row.get('name') == '-' for row in rows):
        return '原表未列额外字段（以 `-` 表示）。\n'
    preferred = ['name', 'type', 'must', 'suffix', 'desc', 'demo']
    keys = [key for key in preferred if any(key in row for row in rows)]
    keys += sorted(set().union(*(set(row) for row in rows)) - set(keys))
    labels = {'name': '字段', 'type': '类型', 'must': '必填', 'suffix': '适用文件类型', 'desc': '说明', 'demo': '官方示例值'}
    labels.update(label_overrides or {})
    out = ['| ' + ' | '.join(labels.get(k, k) for k in keys) + ' |', '| ' + ' | '.join('---' for k in keys) + ' |']
    for row in rows:
        out.append('| ' + ' | '.join(('`' + cell(row.get(k, '')) + '`') if k == 'name' else cell(proofread_description(row.get(k, '')) if k == 'desc' else row.get(k, '')) for k in keys) + ' |')
    return '\n'.join(out) + '\n'


def omit_compliance(example):
    """Omit the unsupported data.detail.Compliance field from usage examples."""
    try:
        response = json.loads(example)
    except (json.JSONDecodeError, TypeError):
        if not isinstance(example, str) or COMPLIANCE_FIELD not in example:
            return example
        # The official Android example is missing its final closing brace.
        response = json.loads(example.rstrip() + '\n}')
    data = response.get('data') if isinstance(response, dict) else None
    if not isinstance(data, dict):
        return example
    detail_value = data.get('detail')
    if isinstance(detail_value, str):
        try:
            detail = json.loads(detail_value)
        except json.JSONDecodeError:
            if f'"{COMPLIANCE_FIELD}"' in detail_value:
                raise
            return example
    else:
        detail = detail_value
    if not isinstance(detail, dict) or COMPLIANCE_FIELD not in detail:
        return example
    del detail[COMPLIANCE_FIELD]
    if isinstance(detail_value, str):
        data['detail'] = json.dumps(detail, ensure_ascii=False)
    return json.dumps(response, ensure_ascii=False, indent='\t')


def render(snapshot, origin):
    assert snapshot['errCode'] == 0, 'Documentation feed did not succeed'
    data = snapshot['data']
    assert set(data) == {'enc', 'sec', 'error'}, 'Review newly introduced source sections'
    date = origin['checked_at'][:10]
    files, coverage, endpoints, params, schemas = {}, [], [], [], []

    def add(path, text):
        assert path not in files, 'Output collision: ' + path
        files[path] = text.rstrip() + '\n'

    def mark(path, *parts):
        coverage.append({'source_pointer': pointer('data', *parts), 'local_file': path})

    def header(title, nav='index.md', nav_label='索引'):
        title = TITLE_CORRECTIONS.get(title, title)
        return f'# {title}\n\n接口资料核验于 {date}。返回 [{nav_label}]({nav})。 [天御 API 中心]({SOURCE})\n\n'

    for group, directory in GROUPS.items():
        assert set(data[group]) == {'views', 'lists', 'params'}, 'Review new product sections'
        for key, spec in data[group]['lists'].items():
            items = [(key, spec, ('lists', key))] if spec['method'] else []
            if not spec['method']:
                assert key == 'details-ai', 'Review new navigation-only interface'
                for subkey in sorted(set(spec) - {'children'}):
                    mark('references/detection/ai.md', group, 'lists', key, subkey)
            for i, child in enumerate(spec.get('children', [])):
                slug = ['ai-start', 'ai-status', 'ai-details'][i]
                assert child['name'] == ['创建任务', '查询状态', '查询结果'][i]
                items.append((slug, child['response'], ('lists', key, 'children', i, 'response')))
                mark('references/detection/ai.md', group, 'lists', key, 'children', i, 'name')
            for slug, item, loc in items:
                filename = 'report' if group == 'sec' and slug == 'download' else NAMES.get(slug, slug)
                path = f'references/{directory}/{filename}.md'
                example = f'references/examples/{group}-{slug}.md'
                endpoint = {'group': group, 'key': slug, 'name': item['name'], 'method': item['method'], 'path': item['path'], 'file': path, 'example': example}
                endpoints.append(endpoint)
                title = header(item['name']) + f"`{item['method']} {item['path']}` · 频率上限 **10 次／秒**\n\n"
                title += f"请求：{item['req-ct']}\n\n响应：{cell(item['res-ct'])}\n\n"
                title += '公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。\n\n'
                if slug == 'download':
                    title += '下载成功时返回文件流；JSON 错误响应按公共响应规则处理。\n\n'
                elif slug == 'ai-start':
                    title += '本接口响应表中的 `data` 指公共响应的根级字段，详见执行要点。\n\n'
                else:
                    title += '下表中的响应字段默认位于公共响应的 `data` 对象中。\n\n'
                title += '## 请求字段\n\n' + table(item['req-params'])
                title += '\n## 响应字段\n\n' + table(item['res-params'])
                title += '\n## 执行要点\n\n' + NOTES[f'{group}/{slug}']
                title += f'\n\n[按需读取完整请求／响应示例](../examples/{group}-{slug}.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。\n'
                add(path, title)
                example_text = header(TITLE_CORRECTIONS.get(item['name'], item['name']) + '：官方示例', f'../{directory}/{filename}.md', '接口说明')
                response_example = item['res-demo']
                if group == 'sec':
                    response_example = omit_compliance(response_example)
                example_text += '按原文保留。' if response_example == item['res-demo'] else '请求示例按原文保留，响应示例按安全检测范围筛选。'
                example_text += 'curl 示例中的相对路径须补全公共基础地址，认证占位符须替换为本次请求的凭证及签名值。是否需要显式指定 HTTP 方法，以及示例存在的其他问题，以接口页说明为准。\n\n## 请求\n\n```sh\n' + item['req-demo'] + '\n```\n\n## 响应\n\n'
                try:
                    json.loads(response_example)
                    fence = 'json'
                except (ValueError, TypeError):
                    fence = 'text'
                example_text += f"```{fence}\n{response_example}\n```\n"
                if fence == 'text' and response_example != '文件流':
                    example_text += '\n原示例不符合 JSON 语法，仅供原文核对；不可直接用作响应解析测试样本。\n'
                add(example, example_text)
                for field in item:
                    assert field in {'name', 'method', 'path', 'req-ct', 'res-ct', 'req-params', 'res-params', 'req-demo', 'res-demo'}, 'Review new endpoint field: ' + field
                    mark(example if field.endswith('-demo') else path, group, *loc, field)

    for platform, topics in data['enc']['params'].items():
        for topic, rows in topics.items():
            slug = PARAM_FILES[topic]
            path = f'references/hardening/params/{slug}.md'
            params.append({'platform': platform, 'topic': topic, 'slug': slug, 'count': len(rows), 'file': path})
            if slug == 'h5-standard':
                rows = [
                    {**row, 'demo': '`js`（与取值说明冲突，见下方提交要点）'}
                    if row['name'] == 'tc' and row.get('demo') == 'js' else row
                    for row in rows
                ]
            text = header(topic, '../index.md') + '以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。\n\n' + table(rows)
            if slug.startswith('h5-'):
                text += '\n本表“适用文件类型”来自原字段 suffix，表示输入文件格式，不是路径的业务 suffix。路径仍为 `h5/standard` 或 `h5/mini`。\n'
            if slug == 'h5-standard':
                text += (
                    '\n## 提交要点\n\n'
                    '- `tc` 必填，按上表选择与项目类型对应的值。标准 Web 项目可提交 `tc=standard`。\n'
                    '- `dl` 为可选的文件字段，`Demo.txt` 是示例文件名。API 中心的文件填写说明不完整。'
                    '需要启用时，先向三六零天御确认文件内容格式及支持范围，再上传配置文件。未启用时省略 `dl`。 '
                    '[三六零天御 H5 加固功能说明](https://bbs.360.cn/thread-16071557-1-1.html)\n'
                    '- 选择 `vmpl` 或 `vmpe` 时，同时提交 `vmp`。\n'
                )
            if slug == 'h5-mini':
                text += '\ntc 必填，取 wechat／ali；ing 的默认模式值原文为 0，与 standard 表的 1 不同，不能跨表复用。\n'
            if slug == 'android-sdk':
                text += '\n选择 soMerge 时必须填写 soMergePkgName；SDK 类型对 name／packages／version 的必填要求见启动页。\n'
            if slug == 'harmony-next':
                rasp_fields = [f"`{row['name']}`" for row in rows
                               if str(row.get('desc', '')).startswith('开启RASP后生效')]
                if rasp_fields:
                    text += '\n' + '、'.join(rasp_fields) + ' 在开启 `rasp`（运行时应用自保护）后生效。\n'
                if {'vmp', 'vmpClassesFile'} <= {row['name'] for row in rows}:
                    text += (
                        '\n`vmpClassesFile` 用于上传定制 VMP 保护文件。官网提供了上传示例。'
                        '配置前请核实文件内容格式及与 `vmp` 的搭配要求。\n'
                    )
            if slug == 'ios-ipa':
                text += '\nshot／record／escape／proxy／airplay／code／vpn／location／memory／simulator 的 1–4 是提醒／退出策略，不是普通布尔开关。\n'
            add(path, text)
            mark(path, 'enc', 'params', platform, topic)

    common = {}
    for platform, topics in data['sec']['params'].items():
        os_name = 'android' if platform.startswith('Android') else 'ios'
        for topic, value in topics.items():
            if isinstance(value, str):
                path = f'references/examples/{os_name}-response.md'
                example = omit_compliance(value)
                fence = 'json' if example != value else 'text'
                example_text = header(topic, '../detection/schemas/index.md')
                example_text += '请按 [解读规则](../detection/interpretation.md) 核对示例中的字段类型和风险含义。'
                add(path, example_text + f'\n\n```{fence}\n{example}\n```\n')
                mark(path, 'sec', 'params', platform, topic)
                continue
            buckets = defaultdict(list)
            for i, row in enumerate(value):
                field = row['name']
                category = field.split('.')[1] if field.startswith('detail.') else 'envelope'
                if category == COMPLIANCE_FIELD:
                    mark('sources/openapi.json', 'sec', 'params', platform, topic, i)
                    continue
                if category == 'envelope':
                    filename, title = 'common-envelope', '公共任务外层字段'
                else:
                    slug, label = SCHEMA_NAMES[category]
                    filename, title = f'{os_name}-{slug}', f'{dict(android="Android", ios="iOS")[os_name]}：{label}'
                path = f'references/detection/schemas/{filename}.md'
                buckets[(path, title)].append(row)
                mark(path, 'sec', 'params', platform, topic, i)
            for (path, title), rows in buckets.items():
                schemas.append({'platform': os_name, 'title': title, 'file': path, 'count': len(rows)})
                if path in common:
                    assert common[path] == rows, 'Shared schema drift; split by platform'
                    continue
                common[path] = rows
                text = header(title, 'index.md') + '以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。\n\n' + table(rows)
                if 'risks' in path:
                    text += '\n`safety` 的表格说明与示例含义相反，须先读 [风险解读规则](../interpretation.md)；示例中的 `Vuls` 及其 `detail` 是以编号为键的对象，风险等级为 1=低、2=中、3=高。\n'
                add(path, text)

    for group, directory in GROUPS.items():
        title = '应用加固' if group == 'enc' else '安全检测'
        text = header(title + '：索引与时序', '../index.md')
        text += ('[核对官网功能并选择参数](parameter-review.md) → 准备输入 → 上传并取得 token → 携带平台参数启动任务并取得 taskId → 查询状态 → 成功后下载产物，失败时查询详情。\n\n' if group == 'enc' else '准备输入 → 上传并取得 token → 启动任务并取得 taskId → 查询状态 → 按需获取风险项、全量详情或报告；AI 解读作为独立的后续任务执行。\n\n')
        text += '先按 [执行环境约定](../execution-environment.md) 确认工作目录、文件范围、命令环境与权限；已有 taskId 时直接进入对应查询／下载页。构造请求前按需读 [HTTP](../openapi.md)、[签名](../signing.md)；等待和恢复见 [执行规则](../workflows.md)。任务过程、固定格式和秒级时间要求见 [单份任务报告规范](../task-report.md)；每个任务只保存一份有目录和概要的完整报告，不记录具体调用接口与服务地址。\n\n## 接口目录\n\n| 操作 | HTTP | 路径 | 上限（次／秒） |\n| --- | --- | --- | --- |\n'
        for e in endpoints:
            if e['group'] == group:
                text += f"| [{TITLE_CORRECTIONS.get(e['name'], e['name'])}]({Path(e['file']).name}) | {e['method']} | `{e['path']}` | 10 |\n"
        text += '\n## type／suffix 支持表\n\n' + table(data[group]['views']['type_suffix'], {'name': 'type', 'must': '是否支持', 'suffix': '支持的 suffix 值'})
        report_template = 'hardening' if group == 'enc' else 'detection'
        report_label = '加固任务报告模板' if group == 'enc' else '检测任务报告模板'
        text += f'\n固定报告模板：[{report_label}](../../assets/report-templates/{report_template}.md)。所有平台、子类型及重复任务保持本业务模板的结构与表头一致。\n'
        if group == 'enc':
            text += '\n## 平台参数：只读当前子类型\n\n'
            for p in params:
                text += f"- [{TITLE_CORRECTIONS.get(p['topic'], p['topic'])}](params/{p['slug']}.md)：{p['count']} 个字段。\n"
            text += '\n本地快照把 `webview` 列为支持的子类型。配置前核对官网的 `webview` 参数说明，仅使用明确适用于该子类型的字段。\n\n[官方调用时序图（离线）](../../assets/hardening-sequence.png)。\n'
        else:
            text += '\n## 报告 ext\n\n' + table(data[group]['views']['ext'], {'name': 'ext', 'must': '是否支持', 'suffix': '格式说明'})
            text += '\n[响应字段索引](schemas/index.md) · [扫描响应处理](interpretation.md#扫描响应处理) · [风险解读](interpretation.md) · [AI 解读](ai.md) · [官方时序图（离线）](../../assets/detection-sequence.png)。\n\n当前类型表仅公开 android／ios。错误码中提到的 H5 扫描和未列出的其他平台不视为可直接调用能力；ios/framework 在概览列为支持，但错误码旧说明只列 ipa，遇到差异保留诊断并核实。\n'
        add(f'references/{directory}/index.md', text)
        mark(f'references/{directory}/index.md', group, 'views')

    text = header('AI 解读：三步流程')
    text += '这是检测目录的父节点，本身没有 HTTP 方法或路径；原父页面的请求表和响应表仅包含占位项。实际调用以下子接口，其频率上限均标为 10 次／秒。\n\n'
    for e in endpoints:
        if e['key'].startswith('ai-'):
            text += f"- [{TITLE_CORRECTIONS.get(e['name'], e['name'])}]({Path(e['file']).name})：`{e['method']} {e['path']}`。\n"
    text += '\n使用已有检测 taskId → 发送 POST 请求创建解读任务 → 保存根级 data 中返回的真实 analysisId → 通过 GET 查询状态（100508 表示继续等待）→ 通过 POST 查询结果。无需重新提交原始扫描包或 token。只有用户要求解释风险或已授权此步骤时才创建，不把 AI 解释等同于重新检测。\n\n100509 核查 ID；100510 表示解读失败。各接口页分别说明 HTTP 方法、示例语法错误及成功响应结构定义不完整的问题。\n'
    add('references/detection/ai.md', text)

    text = header('检测响应：按平台／字段组检索', '../index.md')
    text += '按 [扫描响应处理](../interpretation.md#扫描响应处理) 在执行工具内提取本次需要的字段。解读风险前先核对 [语义差异](../interpretation.md)。\n\n| 平台 | 字段组 | 字段数 |\n| --- | --- | --- |\n'
    for s in schemas:
        text += f"| {s['platform']} | [{s['title']}]({Path(s['file']).name}) | {s['count']} |\n"
    text += '\n[Android 响应示例](../../examples/android-response.md) · [iOS 响应示例](../../examples/ios-response.md)。\n'
    add('references/detection/schemas/index.md', text)

    text = header('完整错误码', 'index.md') + '先按 code 精确定位，不需读取其他接口。100000 表示常规接口处理成功；100508 是 AI 已受理／处理中，见 [AI 特例](detection/ai.md)。保留脱敏 msg 与 rid。\n\n| code | 官方含义 | 处理建议 |\n| --- | --- | --- |\n'
    extra_checks = {
        '100001': '时间戳格式可疑时，先 [检查本地时间戳](signing.md#生成与检查时间戳)。',
        '100201': 'multipart 请求还须核对签名中的 `Param` 是否包含本次发送的表单字段及其值。 [签名构造规则](signing.md#构造规则)',
        '100352': '启动任务收到此码时，见 [上传凭证失效后的恢复](workflows.md#上传凭证失效后的恢复)。',
    }
    for row in data['error']:
        assert set(row) == {'code', 'msg', 'desc'}
        code = row['code']
        advice = proofread_description(row['desc'])
        if code == '100505':
            advice = '记录返回的错误码和请求 ID。天御 OpenAPI 暂不提供隐私合规业务。'
        elif code in extra_checks:
            advice = advice.rstrip('。') + '。' + extra_checks[code]
        text += f"| {cell(code)} | {cell(row['msg'])} | {cell(advice)} |\n"
    text += '\n100169 先退避再核对限流；100101／100102 分别检查 1 分钟 nonce 唯一性／时间窗；100163 检查有效期；100164 核对 [签名](signing.md)。重复创建的风险及有限重试规则见 [执行规则](workflows.md)。\n'
    add('references/errors.md', text)
    mark('references/errors.md', 'error')

    text = header('总目录与快速检索', '../SKILL.md', 'Skill 入口')
    text += '通常从 [Skill 入口](../SKILL.md) 直接进入业务分支。仅找不到目标时读本页；按需读取接口、平台参数、字段组和业务示例。\n\n## 在线栏目 → 本地位置\n\n| 在线栏目 | 本地入口 |\n| --- | --- |\n| API 说明／密钥管理 | [凭证、资源与步骤](credentials.md) |\n| API 总览 | [加固](hardening/index.md)／[检测](detection/index.md)，包含全部端点索引 |\n| 调用说明 | [HTTP、请求头、响应](openapi.md) |\n| 签名指南 | [签名算法、差异、Postman](signing.md) |\n| 错误码 | [48 条完整码表](errors.md) |\n| 安全加固概览及各接口 | [加固索引](hardening/index.md)，包含 10 份子类型参数表 |\n| 安全检测概览及各接口 | [检测索引](detection/index.md)，含报告格式、AI 三个子接口 |\n| Android／iOS 响应参数 | [响应字段索引](detection/schemas/index.md) |\n\n## 按关键词直达\n\n| 关键词／意图 | 文档 |\n| --- | --- |\n| /360tianyu、统一回复、欢迎内容、子命令提示 | [统一回复与子命令提示](../../../OUTPUT.md) |\n| 免重启、临时凭证、Shell、PowerShell、有效期、清理 | [免重启临时配置](../../../TEMPORARY-CREDENTIALS.md) |\n| token、file、md5、taskId、callback | 对应业务索引的上传／启动接口 |\n| 最新加固功能、参数变动、旧配置 | [加固参数核对](hardening/parameter-review.md) |\n| APK、AAB、SDK、PLUG、hap、app、next、ipa、H5、jar | [加固子类型参数](hardening/index.md) |\n| 加固／检测任务报告、目录、概要、任务过程、参数值、功能状态、开启／关闭、调用地址 | [单份任务报告规范](task-report.md) |\n| 报告格式一致、加固模板、检测模板、同类型／跨类型报告 | [固定报告格式](task-report.md#固定报告格式) |\n| 执行时间、秒级时间、yyyy-mm-dd HH:MM:SS、报告时区 | [时间记录格式](task-report.md#时间记录格式) |\n| 扫描详情、响应筛选 | [扫描响应处理](detection/interpretation.md#扫描响应处理) |\n| BasicAppInfo、Vuls、safety、aiAgent、AppAuthority、Certificate、Entitlements、ThirdSDK、urls | [字段组索引](detection/schemas/index.md) |\n| 仅风险、v3 | [风险项查询](detection/risk.md) |\n| analysisId、100508、AI 解读 | [AI 流程](detection/ai.md) |\n| pdf、doc、md、平台报告内容 | [平台报告下载](detection/report.md)／[单份任务报告](task-report.md) |\n| API_ID、API_KEY、凭证配置、私密输入、环境变量、配置未生效 | [凭证与平台配置引导](credentials.md) |\n| nonce、timestamp、sign、100164 | [签名](signing.md)／[错误码](errors.md) |\n| 工作目录、.tianyu、临时脚本、PowerShell、cmd、管理员、跨目录访问 | [执行环境与文件边界](execution-environment.md) |\n| 中断、超时、重复提交、交付 | [执行规则](workflows.md) |\n| 客户端、MCP、安装、工具映射 | [适配约定](client-integration.md) |\n| 更新、源地址、完整性、覆盖率 | [更新流程](updates.md) |\n\n如支持文件搜索，可在已确认的业务工作目录中搜索所需的已安装 Skill 文件，例如 `rg -n "soMergePkgName" "<Skill 安装目录>/references/hardening/params"`；先替换实际安装路径，命中后只读取对应文件。来源快照用于维护审计和工具内部比对。\n'
    add('references/index.md', text)

    all_leaves = list(leaves(data, '/data'))
    uncovered = [leaf for leaf in all_leaves if not any(leaf == item['source_pointer'] or leaf.startswith(item['source_pointer'] + '/') for item in coverage)]
    assert not uncovered, 'Uncovered source content: ' + repr(uncovered[:10])
    stats = {'endpoints': len(endpoints), 'hardening_endpoints': sum(e['group'] == 'enc' for e in endpoints), 'detection_endpoints': sum(e['group'] == 'sec' for e in endpoints), 'error_codes': len(data['error']), 'hardening_parameter_rows': sum(p['count'] for p in params), 'detection_schema_rows': sum(s['count'] for s in schemas), 'hardening_parameter_pages': len(params), 'schema_files': len(common), 'source_data_leaves': len(all_leaves), 'covered_source_data_leaves': len(all_leaves), 'offline_images': len(origin['images'])}
    manifest = {'source_url': SOURCE, 'checked_at': origin['checked_at'], 'snapshot': 'sources/openapi.json', 'snapshot_content_sha256': digest(snapshot), 'stats': stats, 'generated_files': sorted(files), 'endpoints': endpoints, 'parameter_pages': params, 'schema_pages': schemas, 'static_sections': origin['static_sections']}
    files['sources/manifest.json'] = json.dumps(manifest, ensure_ascii=False, indent=2) + '\n'
    files['sources/coverage.json'] = json.dumps(coverage, ensure_ascii=False, indent=2) + '\n'
    return files, stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Check generated content and local references without writing files')
    parser.add_argument('--snapshot', type=Path, default=ROOT / 'sources/openapi.json')
    parser.add_argument('--origin', type=Path, default=ROOT / 'sources/origin.json')
    parser.add_argument('--output', type=Path, default=ROOT)
    args = parser.parse_args()
    files, stats = render(json.loads(args.snapshot.read_text(encoding='utf-8')), json.loads(args.origin.read_text(encoding='utf-8')))
    errors = []
    for name, content in files.items():
        path = args.output / name
        if args.check:
            if not path.is_file() or path.read_text(encoding='utf-8') != content:
                errors.append('Generated content differs: ' + name)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding='utf-8')
    if args.check:
        for path in args.output.rglob('*.md'):
            content = path.read_text(encoding='utf-8')
            for match in re.finditer(r'\[[^\]]+\]\(([^)]+)\)', content):
                target = match.group(1)
                if '://' not in target and not target.startswith('#'):
                    if not (path.parent / target.split('#', 1)[0]).is_file():
                        errors.append(f'Missing local reference: {path.relative_to(args.output)} -> {target}')
            if len(re.findall(r'^```', content, re.M)) % 2:
                errors.append('Unbalanced code fence: ' + str(path))
        origin = json.loads(args.origin.read_text(encoding='utf-8'))
        for item in origin['images']:
            path = args.output / item['file']
            if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != item['sha256']:
                errors.append('Offline image missing or changed: ' + item['file'])
    if errors:
        raise SystemExit('\n'.join(errors))
    print(json.dumps({'result': 'checked' if args.check else 'built', **stats}, ensure_ascii=False))


if __name__ == '__main__':
    main()
