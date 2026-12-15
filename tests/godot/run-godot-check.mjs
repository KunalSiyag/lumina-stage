import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { createServer } from 'vite';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const GODOT = '/home/kunalsiyag/.local/bin/godot';
const CASES = new Set(['spriteframes', 'nested', 'lit', 'tileset-blob', 'tileset-corner']);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function usage() {
  console.log(`Usage: node tests/godot/run-godot-check.mjs [--case spriteframes|nested|lit|tileset-blob|tileset-corner] [--break region|path|bit] [--bundle <dir-or-zip>] [--tileset <dir> --layout corner|blob]\nWith no arguments, runs all five cases. Negative --break runs must exit nonzero; --break bit checks an invalid side bit in corner mode.`);
}

function parseArgs(argv) {
  const options = { cases: [], breakKind: null, bundle: null, tileset: null, layout: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === '--case' && CASES.has(value)) {
      options.cases.push(value);
      i += 1;
    } else if (arg === '--break' && (value === 'region' || value === 'path' || value === 'bit')) {
      options.breakKind = value;
      i += 1;
    } else if (arg === '--bundle' && value) {
      options.bundle = value;
      i += 1;
    } else if (arg === '--tileset' && value) {
      options.tileset = value;
      i += 1;
    } else if (arg === '--layout' && (value === 'corner' || value === 'blob')) {
      options.layout = value;
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (options.bundle && (options.cases.length > 0 || options.breakKind || options.tileset || options.layout)) throw new Error('--bundle cannot be combined with TileSet options, --case, or --break.');
  if (options.tileset && (options.cases.length > 0 || options.breakKind)) throw new Error('--tileset cannot be combined with --case or --break.');
  if (options.tileset && !options.layout) throw new Error('--tileset requires --layout corner|blob.');
  if (options.layout && !options.tileset) throw new Error('--layout requires --tileset <dir>.');
  if (options.cases.length === 0 && !options.bundle && !options.tileset) {
    options.cases = [options.breakKind === 'bit' ? 'tileset-corner' : options.breakKind ? 'spriteframes' : 'all'];
  }
  if (options.cases.length === 1 && options.cases[0] === 'all') options.cases = ['spriteframes', 'nested', 'lit', 'tileset-blob', 'tileset-corner'];
  if (options.breakKind === 'bit' && (options.cases.length !== 1 || options.cases[0] !== 'tileset-corner')) throw new Error('--break bit requires --case tileset-corner.');
  return options;
}

async function standardFixture() {
  const server = await createServer({
    root: REPO,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const [fixtureModule, sheetModule, godotModule, pngModule, imageModule] = await Promise.all([
      server.ssrLoadModule('/tests/fixtures/sprite-fixture.ts'),
      server.ssrLoadModule('/src/shared/export/sheet.ts'),
      server.ssrLoadModule('/src/shared/export/godot.ts'),
      server.ssrLoadModule('/src/shared/export/png.ts'),
      server.ssrLoadModule('/src/shared/image/rgba.ts'),
    ]);
    const sheet = sheetModule.encodeSheet(fixtureModule.standardClips(), { columns: 4 });
    if (sheet.layout.width !== 256 || sheet.layout.height !== 192 || sheet.layout.frames.length !== 10) {
      throw new Error('The standard fixture did not produce a 256x192 ten-frame sheet.');
    }
    const normal = imageModule.createImage(sheet.image.width, sheet.image.height);
    for (let i = 0; i < sheet.image.width * sheet.image.height; i += 1) {
      normal.data[i * 4] = 128;
      normal.data[i * 4 + 1] = 128;
      normal.data[i * 4 + 2] = 255;
      normal.data[i * 4 + 3] = sheet.image.data[i * 4 + 3];
    }
    return {
      'hero.png': sheet.png,
      'hero_n.png': pngModule.encodePng(normal),
      'hero.tres': encoder.encode(godotModule.spriteFramesTres(sheet.layout, { image: 'hero.png' })),
      'hero_canvas.tres': encoder.encode(godotModule.canvasTextureTres({ diffuse: 'hero.png', normal: 'hero_n.png' })),
      'hero_lit.tres': encoder.encode(godotModule.litSpriteFramesTres(sheet.layout, { canvasTexture: 'hero_canvas.tres' })),
    };
  } finally {
    await server.close();
  }
}

async function standardTilesetFixtures() {
  const server = await createServer({
    root: REPO,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const [fixtureModule, godotModule, pngModule, imageModule] = await Promise.all([
      server.ssrLoadModule('/tests/fixtures/tileset-fixture.ts'),
      server.ssrLoadModule('/src/shared/export/godot.ts'),
      server.ssrLoadModule('/src/shared/export/png.ts'),
      server.ssrLoadModule('/src/shared/image/rgba.ts'),
    ]);
    const fixtures = {};
    for (const layout of ['corner', 'blob']) {
      const manifest = { ...fixtureModule.standardTilesetManifest(layout), image: 'tiles.png' };
      const image = imageModule.createImage(manifest.columns * manifest.tileSize, manifest.rows * manifest.tileSize);
      for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
          const tileIndex = Math.floor(y / manifest.tileSize) * manifest.columns + Math.floor(x / manifest.tileSize);
          const offset = (y * image.width + x) * 4;
          image.data[offset] = (tileIndex * 47 + x * 3) % 256;
          image.data[offset + 1] = (tileIndex * 71 + y * 5) % 256;
          image.data[offset + 2] = (tileIndex * 97 + x + y) % 256;
          image.data[offset + 3] = 255;
        }
      }
      const check = fixtureModule.godotCheckManifest(manifest, 'res://tiles.png');
      fixtures[layout] = {
        'tiles.png': pngModule.encodePng(image),
        'tiles.tres': encoder.encode(godotModule.tileSetTres(manifest)),
        'tiles.check.json': encoder.encode(JSON.stringify(check, null, 2)),
      };
    }
    return fixtures;
  } finally {
    await server.close();
  }
}

function pngDimensions(bytes) {
  if (bytes.length < 24 || decoder.decode(bytes.subarray(1, 4)) !== 'PNG') throw new Error('Not a PNG file.');
  return { width: new DataView(bytes.buffer, bytes.byteOffset + 16, 4).getUint32(0), height: new DataView(bytes.buffer, bytes.byteOffset + 20, 4).getUint32(0) };
}

async function writeFiles(directory, files) {
  await mkdir(directory, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(directory, name);
    await writeFile(path, bytes);
    if (name.endsWith('.png')) {
      const dimensions = pngDimensions(bytes);
      console.log(`PNG CHECK file=${name} bytes=${bytes.length} dimensions=${dimensions.width}x${dimensions.height}`);
    } else {
      console.log(`RESOURCE CHECK file=${name} bytes=${bytes.length}`);
    }
  }
}

async function prepareProject(caseName, breakKind, fixture) {
  const project = await mkdtemp(join(tmpdir(), `lumina-godot-${caseName}-`));
  await copyFile(join(HERE, 'project.godot'), join(project, 'project.godot'));
  await copyFile(join(HERE, 'check.gd'), join(project, 'check.gd'));
  let root = 'res://';
  let destination = project;
  if (caseName === 'nested') {
    root = 'res://sub/deeper/';
    destination = join(project, 'sub', 'deeper');
  }
  const names = caseName === 'lit'
    ? ['hero.png', 'hero_n.png', 'hero.tres', 'hero_canvas.tres', 'hero_lit.tres']
    : ['hero.png', 'hero.tres'];
  const files = Object.fromEntries(names.map((name) => [name, fixture[name]]));
  if (breakKind === 'region') {
    const before = 'region = Rect2(128, 64, 64, 64)';
    const after = 'region = Rect2(640, 0, 64, 64)';
    const original = decoder.decode(files['hero.tres']);
    if (!original.includes(before)) throw new Error('Could not find the known-good run frame 2 region to mutate.');
    files['hero.tres'] = encoder.encode(original.replace(before, after));
    console.log(`REGION BEFORE animation=run frame=2 ${before}`);
    console.log(`REGION AFTER  animation=run frame=2 ${after}`);
  } else if (breakKind === 'path') {
    const original = decoder.decode(files['hero.tres']);
    files['hero.tres'] = encoder.encode(original.replace('path="hero.png"', 'path="missing.png"'));
    console.log('PATH MUTATION animation resource hero.tres: hero.png -> missing.png (original fixture untouched)');
  }
  await writeFiles(destination, files);
  if (caseName === 'nested') {
    const text = decoder.decode(files['hero.tres']);
    if (!text.includes('[ext_resource type="Texture2D" path="hero.png" id="1_sheet"]')) throw new Error('Nested export does not retain its sibling texture path.');
    console.log('RELATIVE PATH CHECK hero.tres uses sibling path="hero.png" at res://sub/deeper/');
  }
  return { project, root, stem: 'hero', mode: caseName === 'lit' ? 'lit' : 'unlit', kind: 'spriteframes' };
}

async function prepareTilesetProject(layout, breakKind, fixture) {
  const project = await mkdtemp(join(tmpdir(), `lumina-godot-tileset-${layout}-`));
  await copyFile(join(HERE, 'project.godot'), join(project, 'project.godot'));
  await copyFile(join(HERE, 'check_tileset.gd'), join(project, 'check_tileset.gd'));
  const files = { ...fixture };
  if (breakKind === 'region') {
    const original = decoder.decode(files['tiles.tres']);
    const outsideX = layout === 'corner' ? 4 : 8;
    files['tiles.tres'] = encoder.encode(original.replaceAll('0:0/0', `${outsideX}:0/0`));
    console.log(`ATLAS MUTATION layout=${layout}: declared tile 0:0 -> ${outsideX}:0 outside the atlas (original fixture untouched)`);
  } else if (breakKind === 'path') {
    const original = decoder.decode(files['tiles.tres']);
    files['tiles.tres'] = encoder.encode(original.replace('path="tiles.png"', 'path="missing.png"'));
    console.log(`PATH MUTATION layout=${layout}: tiles.png -> missing.png (original fixture untouched)`);
  } else if (breakKind === 'bit') {
    const original = decoder.decode(files['tiles.tres']);
    const before = '0:0/0/terrain = 0';
    const after = `${before}\n0:0/0/terrains_peering_bit/right_side = 0`;
    if (!original.includes(before)) throw new Error('Could not find the corner mask-0 terrain declaration to mutate.');
    files['tiles.tres'] = encoder.encode(original.replace(before, after));
    console.log('PEERING MUTATION layout=corner: added invalid right_side bit to mask-0 tile (original fixture untouched)');
  }
  await writeFiles(project, files);
  return { project, root: 'res://', stem: 'tiles', layout, kind: 'tileset' };
}

async function prepareExternalTilesetProject(path, layout, fixture) {
  const source = resolve(path);
  const info = await stat(source);
  if (!info.isDirectory()) throw new Error('--tileset expects a directory containing tiles.png and tiles.tres.');
  const files = {
    'tiles.png': new Uint8Array(await readFile(join(source, 'tiles.png'))),
    'tiles.tres': new Uint8Array(await readFile(join(source, 'tiles.tres'))),
    'tiles.check.json': fixture['tiles.check.json'],
  };
  if (!decoder.decode(files['tiles.tres']).includes('path="tiles.png"')) throw new Error('External TileSet must reference its sibling tiles.png.');
  const dimensions = pngDimensions(files['tiles.png']);
  const columns = layout === 'corner' ? 4 : 8;
  const rows = layout === 'corner' ? 4 : 6;
  if (dimensions.width !== columns * 32 || dimensions.height !== rows * 32) {
    throw new Error(`External ${layout} sheet must be ${columns * 32}x${rows * 32}, got ${dimensions.width}x${dimensions.height}.`);
  }
  const project = await mkdtemp(join(tmpdir(), `lumina-godot-tileset-download-${layout}-`));
  await copyFile(join(HERE, 'project.godot'), join(project, 'project.godot'));
  await copyFile(join(HERE, 'check_tileset.gd'), join(project, 'check_tileset.gd'));
  await writeFiles(project, files);
  console.log(`TILESET DOWNLOAD CHECK source=${source} layout=${layout}`);
  return { project, root: 'res://', stem: 'tiles', layout, kind: 'tileset' };
}

async function readBundle(path) {
  const source = resolve(path);
  const info = await stat(source);
  const entries = {};
  if (info.isDirectory()) {
    for (const name of await readdir(source)) entries[name] = new Uint8Array(await readFile(join(source, name)));
  } else {
    Object.assign(entries, unzipSync(new Uint8Array(await readFile(source))));
  }
  const names = Object.keys(entries);
  const stems = names.filter((name) => name.endsWith('.tres') && !name.endsWith('_canvas.tres') && !name.endsWith('_lit.tres'));
  if (stems.length !== 1) throw new Error(`Bundle must contain exactly one unlit SpriteFrames resource; found ${stems.join(', ')}.`);
  const stem = basename(stems[0], '.tres');
  const expected = [`${stem}.png`, `${stem}_n.png`, `${stem}.tres`, `${stem}_canvas.tres`, `${stem}_lit.tres`, 'README.txt'].sort();
  if (names.slice().sort().join('\n') !== expected.join('\n')) throw new Error(`Bundle entries differ from the required six files: ${names.sort().join(', ')}`);
  for (const name of names) {
    if (name.includes('/') || name.includes('\\') || entries[name].length === 0) throw new Error(`Bundle entry ${name} must be a nonempty plain file.`);
  }
  const readme = decoder.decode(entries['README.txt']).toLowerCase();
  if (!readme.includes('copy') || !readme.includes('godot') || !readme.includes('import') || !readme.includes('before') || (!readme.includes('focus') && !readme.includes('open'))) {
    throw new Error('Bundle README does not require copying the files and focusing/opening Godot for PNG import before loading resources.');
  }
  for (const name of names.filter((entry) => entry.endsWith('.tres'))) {
    const text = decoder.decode(entries[name]);
    for (const match of text.matchAll(/path="([^"]+)"/g)) {
      if (match[1].includes('/') || match[1].includes('\\') || !Object.hasOwn(entries, match[1])) throw new Error(`${name} references a non-sibling or missing file: ${match[1]}`);
    }
  }
  console.log(`BUNDLE CHECK source=${source} stem=${stem} entries=${names.sort().join(',')}`);
  console.log('README CHECK import-first instructions present; every resource reference names an existing sibling file');
  return { entries, stem };
}

async function prepareBundleProject(path) {
  const { entries, stem } = await readBundle(path);
  const project = await mkdtemp(join(tmpdir(), 'lumina-godot-bundle-'));
  await copyFile(join(HERE, 'project.godot'), join(project, 'project.godot'));
  await copyFile(join(HERE, 'check.gd'), join(project, 'check.gd'));
  await writeFiles(project, entries);
  return { project, root: 'res://', stem, mode: 'bundle', kind: 'spriteframes' };
}

function runGodot(project, scriptArgs) {
  const args = ['120', GODOT, '--headless', '--path', project, ...scriptArgs];
  console.log(`RUN timeout ${args.join(' ')}`);
  const result = spawnSync('timeout', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  process.stdout.write(output);
  const badLine = output.split('\n').find((line) => /^(?:ERROR|WARNING|SCRIPT ERROR)\b/.test(line));
  console.log(`GODOT RESULT exit=${String(result.status)} signal=${String(result.signal)} forbidden_line=${badLine ?? 'none'}`);
  if (result.error) console.error(`Godot launch failed: ${result.error.message}`);
  return !result.error && result.status === 0 && !badLine;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const needsSprites = options.cases.some((name) => !name.startsWith('tileset-'));
  const needsTilesets = Boolean(options.tileset) || options.cases.some((name) => name.startsWith('tileset-'));
  const [fixture, tilesetFixtures] = await Promise.all([
    needsSprites ? standardFixture() : Promise.resolve(null),
    needsTilesets ? standardTilesetFixtures() : Promise.resolve(null),
  ]);
  const preparations = options.bundle
    ? [await prepareBundleProject(options.bundle)]
    : options.tileset
      ? [await prepareExternalTilesetProject(options.tileset, options.layout, tilesetFixtures[options.layout])]
      : await Promise.all(options.cases.map((caseName) => caseName.startsWith('tileset-')
        ? prepareTilesetProject(caseName.slice('tileset-'.length), options.breakKind, tilesetFixtures[caseName.slice('tileset-'.length)])
        : prepareProject(caseName, options.breakKind, fixture)));
  try {
    for (const preparation of preparations) {
      console.log(`CASE START root=${preparation.root} stem=${preparation.stem} kind=${preparation.kind} mode=${preparation.mode ?? preparation.layout}`);
      if (!runGodot(preparation.project, ['--import'])) return 1;
      const scriptArgs = preparation.kind === 'tileset'
        ? ['--script', 'res://check_tileset.gd', '--', `${preparation.root}${preparation.stem}.tres`, `${preparation.root}${preparation.stem}.check.json`]
        : ['--script', 'res://check.gd', '--', preparation.root, preparation.stem, preparation.mode];
      if (!runGodot(preparation.project, scriptArgs)) return 1;
      console.log(`CASE PASS root=${preparation.root} kind=${preparation.kind} mode=${preparation.mode ?? preparation.layout}`);
    }
    return 0;
  } finally {
    await Promise.all(preparations.map(({ project }) => rm(project, { recursive: true, force: true })));
  }
}

main().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  usage();
  process.exitCode = 1;
});
