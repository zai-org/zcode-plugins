# 下载加固产物：官方示例

接口资料核验于 2026-12-03。返回 [接口说明](../hardening/download.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

按原文保留。curl 示例中的相对路径须补全公共基础地址，认证占位符须替换为本次请求的凭证及签名值。是否需要显式指定 HTTP 方法，以及示例存在的其他问题，以接口页说明为准。

## 请求

```sh
curl --location '/v2/proxy/enc/android/apk/va2BmPPVhq8o0BMezUJdkA6t0EP1Jpbj' \
--header 'apiID: {{api_id}}' \
--header 'sign: {{sign}}' \
--header 'nonce: {{nonce}}' \
--header 'timestamp: {{timestamp}}'
```

## 响应

```text
文件流
```
