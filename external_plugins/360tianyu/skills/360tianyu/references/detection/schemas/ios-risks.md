# iOS：漏洞与风险

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `detail.Vuls` | Object | 是 | 扫描风险相关信息 | {} |
| `detail.Vuls.name` | String | 是 | 漏洞风险类型 | 组件安全检测 |
| `detail.Vuls.detail.title` | String | 是 | 检测项目 | Activity组件导出风险 |
| `detail.Vuls.detail.name` | String | 是 | 检测目的 | 检测App程序的Activity组件是否导出。 |
| `detail.Vuls.detail.purpose` | String | 是 | 检测目的说明 | 。 |
| `detail.Vuls.detail.level` | Integer | 是 | 风险等级：1=低、2=中、3=高 | 1 |
| `detail.Vuls.detail.desc` | String | 是 | 风险描述 | Activity组件的属性exported被设置为true，或未设置exported值，但IntentFilter不为空时，activity被认为是导出的，可通过设置相应的Intent唤起activity。黑客可能构造恶意数据针对导出activity组件实施越权攻击。 |
| `detail.Vuls.detail.detect` | String | 是 | 检测步骤 | 1、反编译提取应用的AndroidManifest文件并解析获取所有注册的Activity组件；\n2、查看是否显式的设置可导出信息或者配置了意图过滤器。。 |
| `detail.Vuls.detail.safety` | Boolean | 是 | 检测结果，true:风险、false:安全 | true |
| `detail.Vuls.detail.safety_desc` | Object | 是 | 结果描述 | {} |
| `detail.Vuls.detail.count` | String | 是 | 风险数量 | 0 |
| `detail.Vuls.detail.suggest` | String | 是 | 处理建议 | 风险 |
| `detail.Vuls.detail.solution` | String | 是 | 解决方案 | 如果组件不需要与其他app共享数据或交互，请将AndroidManifest.xml配置文件中设置该组件为exported = “False”；如果组件需要与其他app共享数据或交互，请对组件进行权限控制和参数校验。。 |
| `detail.Vuls.detail.detail` | Object | 是 | 检测详情 | {} |
| `detail.Vuls.detail.type` | Boolean | 是 | 风险类型标识 | 1 |
| `detail.Vuls.detail.permissionDetails` | String | 是 | 权限风险详情 |  |
| `detail.Vuls.detail.aiAgent` | String | 是 | AI 解读 |  |

`safety` 的表格说明与示例含义相反，须先读 [风险解读规则](../interpretation.md)；示例中的 `Vuls` 及其 `detail` 是以编号为键的对象，风险等级为 1=低、2=中、3=高。
