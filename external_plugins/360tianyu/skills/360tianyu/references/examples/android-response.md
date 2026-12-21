# Android 响应示例

接口资料核验于 2026-12-03。返回 [索引](../detection/schemas/index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

请按 [解读规则](../detection/interpretation.md) 核对示例中的字段类型和风险含义。

```json
{
	"code": 100000,
	"msg": "处理成功 ",
	"rid": "a6deb6a6-33c6-4c88-be80-ea2b9b2f6252",
	"data": {
		"status": 3,
		"desc": "扫描成功",
		"taskId": "htdIQq60eXdSkfSt8iw9WgsNqE9uQram",
		"md5": "e01464fe319cd6bcd7f866ed45c6d332",
		"name": "xxx",
		"pname": "xxx.android.pro",
		"version": "2.27.0",
		"detail": {
			"BasicAppInfo": {
				"FileMD5": "e01464fe319cd6bcd7f866ed45c6d332",
				"minSdkVersion": 21,
				"IconPath": "xxx.png",
				"PackageName": "xxx.android.pro",
				"ReinforcedName": "none",
				"VersionName": "2.27.0",
				"targetSdkVersion": 35,
				"ScanTime": "34s",
				"AppName": "xxx",
				"FileSize": "26.58 MB"
			},
			"Vuls": {
				"0": {
					"name": "组件安全检测",
					"detail": {
						"1": {
							"title": "Activity组件导出风险",
							"name": "检测App程序的Activity组件是否导出。",
							"level": 1,
							"desc": "Activity组件的属性exported被设置为true，或未设置exported值，但IntentFilter不为空时，activity被认为是导出的，可通过设置相应的Intent唤起activity。黑客可能构造恶意数据针对导出activity组件实施越权攻击。",
							"detect": "1、反编译提取应用的AndroidManifest文件并解析获取所有注册的Activity组件；\n2、查看是否显式的设置可导出信息或者配置了意图过滤器。",
							"safety": true,
							"safety_desc": {
								"true": "该应用不存在Activity组件导出风险。",
								"false": "该应用存在Activity组件导出风险。"
							},
							"count": "0",
							"suggest": "风险",
							"solution": "如果组件不需要与其他app共享数据或交互，请将AndroidManifest.xml配置文件中设置该组件为exported = “False”；如果组件需要与其他app共享数据或交互，请对组件进行权限控制和参数校验。",
							"type": 1,
							"detail": [],
							"aiAgent": null
						}
					}
				}
			}
		},
		"createdTime": "2025-05-19 11:26:19",
		"updatedTime": "2025-05-19 11:30:37"
	}
}
```
