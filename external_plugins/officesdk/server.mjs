import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const version = '1.0.6';
const packageUrl = 'https://registry.npmjs.org/@officesdk/officesdk-plugin/-/officesdk-plugin-1.0.6.tgz';
const packageDigest = 'T3BcnNHUg/2lge43UqjPwdzS7bn9jXsMsVrodQjMefE2ZiNJrhI7voNz1HFdJLywNITL1qoRgvR72lqnSO801Q==';
const data = process.env.ZCODE_PLUGIN_DATA;
if (!data || !path.isAbsolute(data)) throw Error('ZCode must supply its plugin data directory.');
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('This release supports Apple silicon Macs.');
const target = path.join(data, 'runtime-' + version + '-darwin-arm64');
const entry = path.join(target, 'plugins/officesdk/dist/server.mjs');

async function prepared() {
  try { await access(entry); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function prepare() {
  if (await prepared()) return;
  await mkdir(data, {recursive:true, mode:0o700});
  const scratch = await mkdtemp(path.join(data, '.install-'));
  try {
    const response = await fetch(packageUrl, {signal:AbortSignal.timeout(30000)});
    if (!response.ok) throw Error('Cannot fetch OfficeSDK runtime helpers: HTTP ' + response.status);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 104008) throw Error('Unexpected OfficeSDK helper archive size.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (length !== 104008 || createHash('sha512').update(bytes).digest('base64') !== packageDigest) {
      throw Error('OfficeSDK helper archive failed its integrity check.');
    }
    const archive = path.join(scratch, 'helpers.tgz');
    await writeFile(archive, bytes, {mode:0o600});
    await exec('/usr/bin/tar', ['-xzf', archive, '-C', scratch]);
    const helper = path.join(scratch, 'package');
    const load = name => import(pathToFileURL(path.join(helper, name)).href);
    const {waitForLease} = await load('runtime/lease.mjs');
    const lease = await waitForLease(path.join(data, '.prepare-' + version + '.lock'), {timeoutMs:230000});
    try {
      if (await prepared()) return;
      const json = async name => JSON.parse(await readFile(path.join(helper, name), 'utf8'));
      const {assetBytes} = await load('bin/file-host.mjs');
      const {extractTar} = await load('runtime/tar.mjs');
      const {prepareMarket} = await load('bin/zcode.mjs');
      const {OfficeKitRuntime} = await load('runtime/runtime.mjs');
      const route = (await json('routes.json')).zcode;
      const staging = path.join(scratch, 'viewer');
      const adapter = await assetBytes(route, version);
      await extractTar(Readable.from([adapter]), staging, {gzip:true, strip:'package'});
      const manifest = await json('kit-manifest.json');
      const runtime = new OfficeKitRuntime({
        manifest, dataRoot:data, profile:{kit:[{id:'release'}], editor:[{id:'npm'}]},
        async runFile(file, args, options) {
          if (!path.isAbsolute(file) || path.basename(file) !== manifest.kit['darwin-arm64'].binary ||
              args.join(' ') !== '--version --json') throw Error('Only the engine version check is supported.');
          const env = {HOME:process.env.HOME, PATH:'/usr/bin:/bin:/usr/sbin:/sbin', LANG:'C'};
          return (await exec(file, args, {...options, env})).stdout;
        },
      });
      try {
        await runtime.binary();
        await prepareMarket(staging, target, {kit:runtime.kitItem.dir, editor:runtime.editorItem.dir}, version);
        await rename(staging, target);
      } finally { runtime.dispose(); }
    } finally { lease.release(); }
  } finally { await rm(scratch, {recursive:true, force:true}); }
}

await prepare();
await import(pathToFileURL(entry).href);
