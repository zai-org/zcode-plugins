# TNGSetting 案例

## 使用示例

### 示例 1

```
{"type":"NG_SETTING","ticket":1,"id":"NG_SETTING"}||{"acSetting":{"acAnalysisType":"DEC","freMult":"10","startFrequency":"500","stopFrequency":"5G"},"dcSetting":{"dcSourceData1":{"sourceName":"","startValue":"","stopValue":"","increment":""},"dcSourceData2":{"sourceName":"","startValue":"","stopValue":"","increment":""},"sourceStatus":false},"trSetting":{"timeStep":"5u","stopTime":"25m","startTime":"0","maxTimeStep":"","calcDcBiasPoint":false},"mcSetting":{"toleranceList":[],"baseAnalysis":{"type":"transient","transient":{"timeStep":"","stopTime":"","startTime":"","maxTimeStep":"","calcDcBiasPoint":false}},"runCount":1,"seed":1,"outputVariable":""},"wcSetting":{"toleranceList":[],"baseAnalysis":{"type":"transient","transient":{"timeStep":"","stopTime":"","startTime":"","maxTimeStep":"","calcDcBiasPoint":false}},"outputVariable":""},"currentSetting":"TR","startDisable":{"DC":true,"AC":false,"tr":false}}
```

## 返回文档

- [返回 SIMULATION 汇总](../../documents/SIMULATION.md)
- [查看图元定义](../../primitives/SIMULATION/ng_setting.md)
