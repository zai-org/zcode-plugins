# 创建检测详情 AI 解读任务：官方示例

接口资料核验于 2026-12-03。返回 [接口说明](../detection/ai-start.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

按原文保留。curl 示例中的相对路径须补全公共基础地址，认证占位符须替换为本次请求的凭证及签名值。是否需要显式指定 HTTP 方法，以及示例存在的其他问题，以接口页说明为准。

## 请求

```sh
curl --location '/v2/sec/android/42g6CphS2Lo4DF64TkBu4P1MV20Xevhp/ai' \
--header 'apiID: {{api_id}}' \
--header 'sign: {{sign}}' \
--header 'nonce: {{nonce}}' \
--header 'timestamp: {{timestamp}}'
```

## 响应

```text
{
	"code": 100508,
	"msg": "AI解读任务已提交，正在处理中 ",
	"rid": "0e8e4b21-529b-4156-9a64-f6e96a9c4911",
	"data": {5a443634-6a00-4e51-8449-fc0a77aa6bef}
}
```

原示例不符合 JSON 语法，仅供原文核对；不可直接用作响应解析测试样本。
