# iOS 响应示例

接口资料核验于 2026-12-03。返回 [索引](../detection/schemas/index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

请按 [解读规则](../detection/interpretation.md) 核对示例中的字段类型和风险含义。

```text
{
	"code": 100000,
	"msg": "处理成功 ",
	"rid": "0e8e4b21-529b-4156-9a64-f6e96a9c4911",
	"data": {
		"status": 3,
		"desc": "扫描成功",
		"taskId": "EB5XuSlPqlKoHcBvkXOvNz9d2K5fhES8",
		"md5": "add141a69f84642f05849dba680b8ad9",
		"name": "HXC博客",
		"pname": "io.dcloud.H52FEA8E4",
		"version": "1.0.0",
		"detail": {
			"BasicAppInfo": {
				"display_name": "xxx",
				"bundle_id": "ixxx",
				"executable": "xxx",
				"short_version_string": "1.0.0",
				"bundle_version": "83",
				"platform_version": "10.0",
				"sdk_version": "iphoneos10.0",
				"minimum_os_version": "6.0",
				"url_schemes": [],
				"support_devices": [],
				"icon_path": [],
				"icon_data": "",
				"simulator_arch": [],
				"md5": "add141a69f84642f05849dba680b8ad9",
				"sha1": "add141a69f84642f05849dba680b8ad9",
				"sha256": "add141a69f84642f05849dba680b8ad9",
				"scandate": "2025-05-22 17:08:13",
				"size": "9.40m (9853458b)"
			},
			"AppAuthority": {},
			"Certificate": {},
			"ThirdSDK": [],
			"urls": {},
			"Vuls": {
				"1": {
					"name": "自身安全",
					"detail": {
						"1": {
							"title": "无法上架Appstore风险检测",
							"name": "RefusedByAppstore",
							"purpose": "检测ipa包是否存在违规调用导致无法上架Appstore。",
							"level": 1,
							"desc": "Appstore上架之前会有比较严格的审核机制，当程序中调用出依赖的外部库外的库文件时，就会被阻止上架Appstore，需要进行整改。在Appstore的审核机制中，如果敏感函数使用dlopen打开一个未被调用的库文件时，就会提示与“App Store Review Guideline 2.5.2”冲突，导致审核被拒无法上架Appstore。",
							"safety": false,
							"safety_desc": {
								"true": "安全。",
								"false": "不安全。"
							},
							"count": 0,
							"detect": "1、反编译二进制文件；\n2、读取二进制加载的dylib列表；\n3、根据dylib列表和类名方法名判断是否违规。",
							"suggest": null,
							"solution": "自查代码，删除私有api调用和风险函数的调用。",
							"type": 1,
							"detail": [],
							"aiAgent": null,
							"permissionDetails": null
						}
					}
				}
			},
			"Err": 0,
			"ErrMsg": null
		},
		"createdTime": "2025-05-22 17:07:37",
		"updatedTime": "2025-05-22 17:09:56"
	}
}
```
