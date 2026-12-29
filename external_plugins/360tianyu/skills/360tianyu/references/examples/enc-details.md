# 查询加固任务详情：官方示例

接口资料核验于 2026-12-03。返回 [接口说明](../hardening/details.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

按原文保留。curl 示例中的相对路径须补全公共基础地址，认证占位符须替换为本次请求的凭证及签名值。是否需要显式指定 HTTP 方法，以及示例存在的其他问题，以接口页说明为准。

## 请求

```sh
curl --location '/v2/enc/harmony/p5kFPaFBkUhtZDLH3BzQpRsolOVru9V5/details' \
--header 'apiID: {{api_id}}' \
--header 'sign: {{sign}}' \
--header 'nonce: {{nonce}}' \
--header 'timestamp: {{timestamp}}'
```

## 响应

```json
{
    "code": 100000,
    "msg": "处理成功 ",
    "rid": "d71ef54c-1a8d-4d02-9768-6f7087082bf4",
    "data": {
        "status": 4,
        "desc": "加固失败",
        "error": "引擎版本不支持",
        "taskId": "p5kFPaFBkUhtZDLH3BzQpRsolOVru9V5",
        "md5": "C9017CDC3B31C340586312Exx38820A24",
        "name": "xxxx银行",
        "pname": "com.xxx.xxbank",
        "version": "2.1.4",
        "createdTime": "2024-10-11 00:06:05",
        "updatedTime": "2024-10-11 00:06:06"
    }
}
```
