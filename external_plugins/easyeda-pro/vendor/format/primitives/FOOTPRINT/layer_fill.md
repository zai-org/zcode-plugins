# TLayerFill

> 返回 [FOOTPRINT 图元索引](../../documents/FOOTPRINT.md)

## 定义

层填充

【外层数据id构造】id 是**数组串** `["LAYER_FILL", 层号]`，层号与 [TLayerWire](./layer.md) 的 `layerId` 是同一套层编号。
⚠️ **层号只存在于 id 里** —— 载荷 `fill` 里的每一项都被 `StrictOmit` 掉了
`layerId` 与 `fillStyle`（写盘时由所属层统一决定）；每一项的字段表同 [TPcbFill](./fill.md)。
（数组串是**键式 id**，见 [TKeyedElementId](../REFERENCE/t-keyed-element-id.md)。）

## 字段

| 字段 | 类型 | 必需 | 约束 | 说明 |
|------|------|------|------|------|
| fill | StrictOmit<[TPcbFill](./fill.md) & { id: string }, 'layerId' \| 'fillStyle'>[] | ✓ | - | 本层的内电层填充列表：每一项是一块填充多边形（字段表同 [TPcbFill](./fill.md)，另多一个 `id`）。 ⚠️ **盘上每一项仍然带 `layerId` 与 `fillStyle`**：写盘的 key 表里就有这两个键 （编码 keys 含 `layerId` 与 `fillStyle`），值取自该填充自身的所属层与其类型 （内电层填充恒为 `"PLANE"`）。 类型上的 `StrictOmit` 只是**输入侧的写法**（喂数据时这两项由所属层统一决定、不必逐项填）， **不要据此认为盘上没有它们**。 |

## JSON Schema

→ [查看 JSON Schema](../../schemas/t-layer-fill.json)

## 校验规则

| 规则 | 级别 | 说明 |
|------|------|------|
| required | ERROR | `fill`: 必需字段 |

## 关联图元

_无关联图元_

## 示例

→ [查看示例](../../examples/FOOTPRINT/t-layer-fill.md)
