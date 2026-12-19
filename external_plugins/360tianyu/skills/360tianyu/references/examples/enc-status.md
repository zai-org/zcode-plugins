# 查询加固任务状态：官方示例

接口资料核验于 2026-12-03。返回 [接口说明](../hardening/status.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

按原文保留。curl 示例中的相对路径须补全公共基础地址，认证占位符须替换为本次请求的凭证及签名值。是否需要显式指定 HTTP 方法，以及示例存在的其他问题，以接口页说明为准。

## 请求

```sh
curl --location '/v2/enc/harmony/p5kFPaFBkUhtZDLH3BzQpRsolOVru9V5/status' \
--header 'apiID: {{api_id}}' \
--header 'sign: {{sign}}' \
--header 'nonce: {{nonce}}' \
--header 'timestamp: {{timestamp}}'
```

## 响应

```json
{
  "code":100000,
  "msg":"成功 ",
  "rid":"cde07ba4-e814-44b4-82bc-a6f01ce5c0f4",
  "data":{
    "status":3,
    "desc":"加固成功"
  }
}
```
