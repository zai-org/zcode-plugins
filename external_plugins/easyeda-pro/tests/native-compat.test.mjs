import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = join(plugin, 'vendor/project');

function records(file) {
  const out = [];
  let docType = '';
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const split = line.indexOf('||');
    if (split < 0) continue;
    const head = JSON.parse(line.slice(0, split));
    const payload = line.slice(split + 2).replace(/\|$/, '');
    const body = payload ? JSON.parse(payload) : null;
    if (head.type === 'DOCHEAD') docType = body.docType;
    out.push({ docType, ...head, body });
  }
  return out;
}

test('generated project meets current native format requirements and shares device identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'easyeda-native-compat-'));
  try {
    const output = join(root, 'project');
    const built = spawnSync(process.execPath, [
      join(project, 'scripts/build.js'),
      '--design', join(project, 'test/fixtures/ai-resistor-link.json'),
      '--dir', output,
    ], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr || built.stdout);

    const sch = records(join(output, 'sch/Schematic1/P1.esch2'));
    const pcb = records(join(output, 'pcb/PCB1.epcb2'));
    assert.ok(sch.some((r) => r.docType === 'SCH_PAGE' && r.type === 'CANVAS'));

    const blobs = new Set(sch.filter((r) => r.type === 'BLOB').map((r) => r.id));
    for (const obj of sch.filter((r) => r.type === 'OBJ')) {
      if (obj.body?.content?.startsWith('blob:')) {
        assert.ok(blobs.has(obj.body.content.slice(5)), 'image OBJ must have a bundled BLOB');
      }
    }

    const preference = pcb.find((r) => r.docType === 'PCB' && r.type === 'PREFERENCE');
    assert.equal(typeof preference?.body?.preferenceConfig, 'string');
    for (const primitive of pcb.filter((r) => r.docType === 'PCB' && r.type === 'PRIMITIVE')) {
      assert.equal(typeof primitive.body?.display, 'boolean', `PRIMITIVE ${primitive.id}`);
    }

    const schematicDevices = new Set(sch.filter((r) => r.docType === 'SCH_PAGE'
      && r.type === 'ATTR' && r.body?.key === 'Device').map((r) => r.body.value));
    const pcbComponents = pcb.filter((r) => r.docType === 'PCB' && r.type === 'COMPONENT');
    assert.equal(pcbComponents.length, 2);
    for (const component of pcbComponents) {
      const device = JSON.parse(component.body.attrs.DeviceName);
      assert.ok(schematicDevices.has(device.uuid), `PCB device ${device.uuid} must match a schematic device`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
