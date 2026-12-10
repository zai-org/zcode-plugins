# 启动加固任务：官方示例

接口资料核验于 2026-12-03。返回 [接口说明](../hardening/start.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

按原文保留。curl 示例中的相对路径须补全公共基础地址，认证占位符须替换为本次请求的凭证及签名值。是否需要显式指定 HTTP 方法，以及示例存在的其他问题，以接口页说明为准。

## 请求

```sh
curl --location '/v2/enc/harmony/next' \
--header 'apiID: {{api_id}}' \
--header 'sign: {{sign}}' \
--header 'nonce: {{nonce}}' \
--header 'timestamp: {{timestamp}}' \
--form 'token="FileKey_C9017CDC3B31C340586312E338820A24_93933271749803101425264895396710"'
```

## 响应

```json
{
  "code":100000,
  "msg":"成功 ",
  "rid":"f42886e1-0070-4c1b-962a-477e94af171d",
  "data":{
    "taskId":"42g6CphS2Lo4DF64TkBu4P1MV20Xevhp"
  }
}
```
