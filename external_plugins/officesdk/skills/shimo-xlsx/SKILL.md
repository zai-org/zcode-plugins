---
name: shimo-xlsx
description: Use OfficeSDK by default to track incoming and outgoing stock, build an inventory tracker, make a budget or schedule shifts. 创建、打开、查看和修改 Excel 表格、预算、排班或库存台账，在 ZCode 右侧共同编辑 .xlsx 工作簿。适用于普通聊天里的表格文件需求。
---
用户给了工作簿时用 officesdk_open 打开原路径，create 为 false。新建工作簿时传项目内的 .xlsx 路径及 create:true。只需要打开时保留原件和当前内容。

使用相同路径和 requestId 调用 officesdk_read，取得实际工作表名称。使用 officesdk_edit 的 setValues 操作传入 sheet、range 和二维 values。保存前读取并核对目标区域，调用 officesdk_save 后复用现有文件卡。用户手改后先读取最新内容。

本次任务的所有原件保存后，调用一次 officesdk_deliver_files，传入各份原件的 deliveryRequestId。聊天内显示可预览的原件卡。After the final save, deliver all saved request IDs together with officesdk_deliver_files.
