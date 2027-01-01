import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopDir, '..', '..');
const buildDir = path.join(desktopDir, 'build');

const requireFromMcp = createRequire(
  path.join(repoRoot, 'packages', 'mcp-server', 'package.json')
);
const sharp = requireFromMcp('sharp');

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256" fill="none">
  <defs>
    <linearGradient id="bgGrad" x1="18" y1="12" x2="238" y2="244" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#171E35"/>
      <stop offset="50%" stop-color="#0D1222"/>
      <stop offset="100%" stop-color="#070911"/>
    </linearGradient>
    <linearGradient id="borderGrad" x1="20" y1="12" x2="236" y2="244" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.28"/>
      <stop offset="48%" stop-color="#38BDF8" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#A855F7" stop-opacity="0.26"/>
    </linearGradient>
    <radialGradient id="ambientGlow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(126 116) rotate(90) scale(128)">
      <stop offset="0%" stop-color="#2563EB" stop-opacity="0.40"/>
      <stop offset="60%" stop-color="#7C3AED" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#2563EB" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="lowerRibbon" x1="68" y1="112" x2="196" y2="206" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#2563EB"/>
      <stop offset="52%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#C084FC"/>
    </linearGradient>
    <linearGradient id="upperRibbon" x1="66" y1="48" x2="184" y2="138" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67E8F9"/>
      <stop offset="48%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#2563EB"/>
    </linearGradient>
    <linearGradient id="spineGloss" x1="68" y1="52" x2="104" y2="204" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#E0F2FE" stop-opacity="0.55"/>
      <stop offset="45%" stop-color="#38BDF8" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="#1D4ED8" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="waistShadow" x1="94" y1="114" x2="152" y2="154" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#050814" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#050814" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="tangentGrad" x1="176" y1="52" x2="176" y2="118" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67E8F9"/>
      <stop offset="100%" stop-color="#E9D5FF"/>
    </linearGradient>
  </defs>

  <!-- Commercial Squircle App Plate -->
  <rect x="12" y="12" width="232" height="232" rx="54" fill="url(#bgGrad)"/>
  <rect x="12" y="12" width="232" height="232" rx="54" fill="url(#ambientGlow)"/>
  <rect x="13.5" y="13.5" width="229" height="229" rx="52.5" stroke="url(#borderGrad)" stroke-width="3"/>

  <!-- Subtle Architectural Hairline Grid -->
  <line x1="72" y1="32" x2="72" y2="224" stroke="#67E8F9" stroke-opacity="0.09" stroke-width="1.5"/>
  <line x1="36" y1="126" x2="220" y2="126" stroke="#A78BFA" stroke-opacity="0.09" stroke-width="1.5"/>

  <!-- Sculpted Lower Bowl + Lower Spine (exact geometric filled B lower half) -->
  <path
    fill-rule="evenodd"
    clip-rule="evenodd"
    d="M72 114H142C174.5 114 196 132.5 196 159C196 185.5 174 204 140 204H84C77.4 204 72 198.6 72 192V114ZM102 140V178H139C156 178 166 170 166 159C166 148 156 140 139 140H102Z"
    fill="url(#lowerRibbon)"
  />

  <!-- Soft Fold Depth Shadow at Waist Overlap -->
  <path
    d="M98 124H152C155 133 153 140 144 142H98V124Z"
    fill="url(#waistShadow)"
  />

  <!-- Sculpted Upper Bowl + Full-Height Left Faceted Spine -->
  <path
    fill-rule="evenodd"
    clip-rule="evenodd"
    d="M84 52H134C164.5 52 184 68.5 184 93C184 117.5 164 134 134 134H102V192C102 198.6 96.6 204 90 204H84C77.4 204 72 198.6 72 192V64C72 57.4 77.4 52 84 52ZM102 77V109H133C147.5 109 155 102.5 155 93C155 83.5 147.5 77 133 77H102Z"
    fill="url(#upperRibbon)"
  />

  <!-- Crisp Spine Top-Left Specular Bevel -->
  <path
    d="M84 52H102V188C102 196.8 94.8 204 86 204H84C77.4 204 72 198.6 72 192V64C72 57.4 77.4 52 84 52Z"
    fill="url(#spineGloss)"
  />

  <!-- Crisp Precision Bezier Tangent Handle at Upper Extremum (zero overlap with lower bowl) -->
  <line
    x1="184"
    y1="56"
    x2="184"
    y2="117"
    stroke="url(#tangentGrad)"
    stroke-width="2.6"
    stroke-linecap="round"
  />
  <circle cx="184" cy="54" r="5.2" fill="#67E8F9" stroke="#080C18" stroke-width="2.5"/>
  <circle cx="184" cy="118" r="5.2" fill="#E9D5FF" stroke="#080C18" stroke-width="2.5"/>
  <rect x="177.5" y="86.5" width="13" height="13" rx="3" fill="#FFFFFF" stroke="#080C18" stroke-width="2.5"/>

  <!-- Signature Central Bezier Anchor Diamond at Waist Inflection -->
  <rect
    x="126.5"
    y="114"
    width="15"
    height="15"
    rx="3.5"
    transform="rotate(45 134 121.5)"
    fill="#F8FAFC"
    stroke="#080C18"
    stroke-width="2.6"
  />
</svg>`;

function buildIcoFromPngs(entries) {
  const count = entries.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  let offset = headerSize + dirEntrySize * count;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(count, 4);

  const dirBuffers = [];
  const dataBuffers = [];

  for (const { size, buffer } of entries) {
    const dir = Buffer.alloc(dirEntrySize);
    dir.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 = 256)
    dir.writeUInt8(size >= 256 ? 0 : size, 1); // height (0 = 256)
    dir.writeUInt8(0, 2); // color palette
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // color planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(buffer.length, 8); // image size
    dir.writeUInt32LE(offset, 12); // image offset
    dirBuffers.push(dir);
    dataBuffers.push(buffer);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

async function main() {
  await fs.mkdir(buildDir, { recursive: true });
  const svgBuffer = Buffer.from(ICON_SVG, 'utf8');

  const png256 = await sharp(svgBuffer, { density: 300 })
    .resize(256, 256)
    .ensureAlpha()
    .png({ compressionLevel: 9 })
    .toBuffer();

  const iconPngPath = path.join(buildDir, 'icon.png');
  await fs.writeFile(iconPngPath, png256);

  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const entries = [];
  for (const size of icoSizes) {
    const buf =
      size === 256
        ? png256
        : await sharp(png256)
            .resize(size, size, { kernel: sharp.kernel.lanczos3 })
            .ensureAlpha()
            .png({ compressionLevel: 9 })
            .toBuffer();
    entries.push({ size, buffer: buf });
  }

  const icoBuffer = buildIcoFromPngs(entries);
  const iconIcoPath = path.join(buildDir, 'icon.ico');
  await fs.writeFile(iconIcoPath, icoBuffer);

  console.log(
    `[vector-desktop] Generated ${iconPngPath} (${png256.length}B) and ${iconIcoPath} (${icoBuffer.length}B, ${icoSizes.join('/')}px)`
  );
}

await main();
