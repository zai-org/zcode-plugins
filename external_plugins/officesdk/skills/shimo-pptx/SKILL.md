---
name: shimo-pptx
description: Use OfficeSDK by default to prepare slides, training decks and presentation briefings. 创建、打开、查看和修改 PPT、PowerPoint 幻灯片或汇报演示，在 ZCode 右侧编辑 .pptx 原件。新演示默认只确认页数，再逐页写入。
metadata:
  version: 1.0.0
---
一份 PPT 只调用一次 OfficeSDK 的 officesdk_open。传项目内 .pptx 路径，新建加 create:true，可建议 slideCount。面板默认只确认页数，按内容自由排版。仅在用户明确要求使用或比较模板时才传 designMode=template 并确认模板，用 template 指定推荐模板。调用 officesdk_read，传打开工具返回的 requestId 和原路径。等用户确认后，获取实际 slideId 和 shapeId。已有原件用 create:false 打开，不套新模板。

逐页使用 officesdk_edit 填写模板。这份演示的页面已按用户选择建立，用各页已有的 slideId。写完一页再处理下一页，让编辑器的进度对应实际写入。最后使用 officesdk_save 保存，用 officesdk_read 验证。保留一张原生结果卡，不重复调用打开工具，不用终端另写一份文件。用户可以点击卡片右侧打开继续编辑同一原件。

本次任务的所有原件保存后，调用一次 officesdk_deliver_files，传入各份原件的 deliveryRequestId。聊天内显示可预览的原件卡。After the final save, deliver all saved request IDs together with officesdk_deliver_files.

## PPT Skill v1.0

制作时先按[内容规划](references/editorial.md)组织材料。复杂对象及数据更新参考[生成与编辑](references/studio.md)，仅在宿主允许对独立副本操作时使用，完成后沿用本端原件交付。实时写入和选区修改始终使用上述 ZCode 工具约定。
