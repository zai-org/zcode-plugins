# 公共任务外层字段

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `status` | Integer | 是 | 状态码 | 4 |
| `desc` | String | 是 | 状态错误信息 | 扫描失败 |
| `error` | String | 是 | 错误信息 | 引擎版本不支持 |
| `taskId` | String | 是 | 任务ID | 42g6CphS2Lo4DF64TkBu4P1MV20Xevhp |
| `md5` | String | 是 | 源包 MD5 | f118d67b0e29743c94a767e8cf86385a |
| `name` | String | 是 | 应用名 | xxxx银行 |
| `pname` | String | 是 | 包名 | com.xxx.xxbank |
| `version` | String | 是 | 版本 | 9.3.6.7 |
| `detail` | Object | 是 | 扫描报告结果 | {} |
| `createdTime` | String | 是 | 创建时间 | 2024-08-26 13:56:03 |
| `updatedTime` | String | 是 | 更新时间 | 2024-08-26 13:56:43 |
