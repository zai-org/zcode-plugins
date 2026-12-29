# 加固文件上传：官方示例

接口资料核验于 2026-12-03。返回 [接口说明](../hardening/upload.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

按原文保留。curl 示例中的相对路径须补全公共基础地址，认证占位符须替换为本次请求的凭证及签名值。是否需要显式指定 HTTP 方法，以及示例存在的其他问题，以接口页说明为准。

## 请求

```sh
curl --location '/v2/proxy/enc/harmony/next' \
--header 'apiID: {{api_id}}' \
--header 'sign: {{sign}}' \
--header 'nonce: {{nonce}}' \
--header 'timestamp: {{timestamp}}' \
--form 'file=@"/C:/Users/Www/Downloads/0914entry-default-signed.hap"' \
--form 'md5="C9017CDC3B31C340586312E338820A24"'
```

## 响应

```json
{
  "code":100000,
  "msg":"成功 ",
  "rid":"5e7cb094-7904-402b-9310-2855665349e9",
  "data":{
    "md5":"f118d67b0e29743c94a767e8cf86385a",
    "token":"FileKey_f118d67b0e29743c94a767e8cf86385a_89674417400685776082934590169144"
  }
}
```
