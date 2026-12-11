// Async function body for vendor/project/scripts/eda.js run. This must run on
// a fresh COPY of an offline-generated project: importChanges updates the PCB.
const pages = await pagesOf();
for (const page of pages) {
  const tab = await eda.dmt_EditorControl.openDocument(page.uuid);
  if (tab && eda.dmt_EditorControl.waitForDocumentReady) {
    await eda.dmt_EditorControl.waitForDocumentReady(tab);
  }
}
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
const pcbs = await pcbsOf();
const requestedSchematic = __args.schematic;
const requestedPcb = __args.pcb;
const schematic = requestedSchematic
  ? schematics.find((s) => s.uuid === requestedSchematic || s.name === requestedSchematic)
  : schematics.length === 1 ? schematics[0] : null;
const pcb = requestedPcb
  ? pcbs.find((p) => p.uuid === requestedPcb || p.name === requestedPcb)
  : pcbs.length === 1 ? pcbs[0] : null;
if (!schematic || !pcb) throw new Error('Select one schematic and PCB by name or UUID with --args');
const tab = await eda.dmt_EditorControl.openDocument(pcb.uuid);
if (tab && eda.dmt_EditorControl.waitForDocumentReady) {
  await eda.dmt_EditorControl.waitForDocumentReady(tab);
}
const before = await eda.pcb_PrimitiveComponent.getAll();
const imported = await eda.pcb_Document.importChanges(schematic.uuid, true);
if (!imported) throw new Error('Native schematic-to-PCB importChanges returned false');
await eda.pcb_Document.save();
const after = await eda.pcb_PrimitiveComponent.getAll();
const drc = await eda.pcb_Drc.check(true, false, true);
if (!Array.isArray(drc)) throw new Error('Native PCB DRC did not return verbose groups');
return {
  schematic: schematic.name,
  pcb: pcb.name,
  imported,
  componentCountBefore: before.length,
  componentCountAfter: after.length,
  drcGroupCount: drc.length,
  drcViolationCount: drc.reduce((n, group) => n + (Number(group.count) || 0), 0),
  drcGroups: drc.slice(0, 20).map((group) => ({ name: group.name, count: group.count }))
};
