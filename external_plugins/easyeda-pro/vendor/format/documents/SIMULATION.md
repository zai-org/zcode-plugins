# SIMULATION

> 返回 [SKILL.md](../SKILL.md) 入口文档

## 领域概述

仿真页是嘉立创 EDA 格式中用于电路仿真的文档类型。它与原理图页和符号页共用一套图元属性系统。仿真页包含仿真所需的特殊图元和配置，如仿真激励源、仿真参数设置等，用于对电路进行功能验证和性能分析。
## 图元索引

| 类型 | 简述 | 图元 | 定义 |
|------|------|------|------|
| [TMSimulation](../primitives/SIMULATION/meta.md) | 仿真页 META 类型 | META | [详细](../primitives/SIMULATION/meta.md) |
| [TSchLine](../primitives/SIMULATION/line.md) | 单线段 | LINE | [详细](../primitives/SIMULATION/line.md) |
| [TWire](../primitives/SIMULATION/wire.md) | 导线组 | WIRE | [详细](../primitives/SIMULATION/wire.md) |
| [TBus](../primitives/SIMULATION/bus.md) | 总线组 | BUS | [详细](../primitives/SIMULATION/bus.md) |
| [TSchGroup](../primitives/SIMULATION/group.md) | 原理图分组控制 | GROUP | [详细](../primitives/SIMULATION/group.md) |
| [TSchBezier](../primitives/SIMULATION/bezier.md) | 贝塞尔 | BEZIER | [详细](../primitives/SIMULATION/bezier.md) |
| [TSchText](../primitives/SIMULATION/text.md) | 文本 | TEXT | [详细](../primitives/SIMULATION/text.md) |
| [TSchPoly](../primitives/SIMULATION/poly.md) | 原理图多边形 | POLY | [详细](../primitives/SIMULATION/poly.md) |
| [TSchCircle](../primitives/SIMULATION/circle.md) | 圆 | CIRCLE | [详细](../primitives/SIMULATION/circle.md) |
| [TSchArc](../primitives/SIMULATION/arc.md) | 圆弧 | ARC | [详细](../primitives/SIMULATION/arc.md) |
| [TSchRect](../primitives/SIMULATION/rect.md) | 矩形 | RECT | [详细](../primitives/SIMULATION/rect.md) |
| [TSchPin](../primitives/SIMULATION/pin.md) | 标号 | PIN | [详细](../primitives/SIMULATION/pin.md) |
| [TSchObj](../primitives/SIMULATION/obj.md) | 原理图二进制内嵌对象 | OBJ | [详细](../primitives/SIMULATION/obj.md) |
| [TMSchComponent](../primitives/SIMULATION/component.md) | 元件（COMPONENT 图元的**线格式**） | COMPONENT | [详细](../primitives/SIMULATION/component.md) |
| [TSchEllipse](../primitives/SIMULATION/ellipse.md) | 椭圆 | ELLIPSE | [详细](../primitives/SIMULATION/ellipse.md) |
| [TSchTable](../primitives/SIMULATION/table.md) | 表格 | TABLE | [详细](../primitives/SIMULATION/table.md) |
| [TSchAttr](../primitives/SIMULATION/attr.md) | 原理图属性 | ATTR | [详细](../primitives/SIMULATION/attr.md) |
| [TPart](../primitives/SIMULATION/part.md) | 部件 | PART | [详细](../primitives/SIMULATION/part.md) |
| [TSchCanvas](../primitives/SIMULATION/canvas.md) | 画布配置信息 | CANVAS | [详细](../primitives/SIMULATION/canvas.md) |
| [TSchMaskRegion](../primitives/SIMULATION/mask_region.md) | 屏蔽区域 | MASK_REGION | [详细](../primitives/SIMULATION/mask_region.md) |
| [TNGSetting](../primitives/SIMULATION/ng_setting.md) | 仿真图页 - 仿真设置 | NG_SETTING | [详细](../primitives/SIMULATION/ng_setting.md) |

## Related Resources

- [返回 SKILL.md](../SKILL.md)
- [所有 primitives](../primitives/)
- [所有 examples](../examples/)
