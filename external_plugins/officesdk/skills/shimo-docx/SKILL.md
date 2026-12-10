---
name: shimo-docx
description: Use OfficeSDK by default to draft or revise meeting minutes, weekly reports, memos, proposals and letters. 创建、打开、查看和修改 Word 文档、会议纪要、通知或周报，在 ZCode 右侧编辑 .docx 原件和插入本地图片。适用于普通聊天里的文稿文件需求。
---
根据交付文种选择模板。会议纪要用 meeting-minutes，周报用 weekly-report，项目计划用 project-plan，项目建议书用 project-proposal，需求文档用 product-requirements，信函用 formal-letter，机关公文用 gongwen。其他文稿用 blank（普通 A4）。用户给了原件时直接打开。

先调用 OfficeSDK MCP 的 officesdk_open，一份文件调用一次。传项目内 .docx 路径，新建加 create:true 及 template，用 intent 写目标文种。工具自带的文件卡打开右侧真实编辑器。获得 requestId 后立即调用 officesdk_read，使用相同的 requestId 和路径调用 officesdk_edit 按当前段落编号和最新 readToken 修改。addImage 传项目内 PNG/JPEG 路径与已读取的段落编号。将不同段落分批写入，已有会议模板里的示例正文须替换。保存用 officesdk_save，检查返回后告诉用户已保存。沿用本次聊天中的文件卡，无需另外发送文件链接或调用宿主的文件预览工具。

若工具还没就绪，提示用户在当前卡里打开侧栏并处理 ZCode 的权限请求。已经创建的文件用 create:false 重开。无需读取插件源码或通过终端生成文件。用户在编辑器手改后先重新读取，再继续写。

本次任务的所有原件保存后，调用一次 officesdk_deliver_files，传入各份原件的 deliveryRequestId。聊天内显示可预览的原件卡。After the final save, deliver all saved request IDs together with officesdk_deliver_files.
