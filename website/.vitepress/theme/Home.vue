<script setup lang="ts">
import { computed } from 'vue';
import { useData, withBase } from 'vitepress';

const REPO = 'https://github.com/craft-lover-lab/craftlover-grbl';
const DOWNLOAD = `${REPO}/releases/latest/download/CraftLover-GRBL-Setup.exe`;
const KOFI = 'https://ko-fi.com/caftloverlab';
const FILES = 'https://craftlover.shop/shop/?category=laser&utm_source=clgrbl&utm_medium=referral&utm_campaign=home_files';

const { lang } = useData();

const T = {
  en: {
    eyebrow: 'GRBL 1.1 · Windows 10/11 · MIT licence',
    h1a: 'Design it. Frame it.',
    h1b: 'Burn it.',
    lead: 'Free laser software for GRBL diode engravers. Draw or import your artwork, set speed and power per colour, check the toolpath, and send it to the machine from one window.',
    download: 'Download for Windows',
    guide: 'Read the guide',
    meta: 'Free forever · no account · works offline',
    worksWith: 'Made for the lasers on your bench',
    anyGrbl: 'or any GRBL 1.1 controller',
    machinesLink: 'See the machine list',
    layersTitle: 'One colour, one job',
    layersText: 'Every colour in your design is a layer with its own mode, speed and power. Layers run top to bottom, so the engraving is done before the part is cut free.',
    cols: ['Layer', 'Mode', 'Speed · Power', 'What it is for'],
    layers: [
      ['Image engrave', 'Image', '3000 · 25%', 'Photos with Jarvis, Stucki or Floyd–Steinberg dithering, and clean white backgrounds.'],
      ['Fill engrave', 'Fill', '6000 · 40%', 'Solid text and logos. Blank stretches are crossed at G0 speed.'],
      ['Score', 'Line', '3000 · 30%', 'Fine outlines, single-line fonts, text along a curve.'],
      ['Cut', 'Line', '300 · 100%', 'Through cuts with passes, kerf offset and air assist.'],
    ],
    f1t: 'See every dot before it burns',
    f1p: 'The cut settings show the photo the way the laser will engrave it. Move the brightness, contrast or gamma sliders and the preview follows. "Actual dots" shows one dot per screen pixel, so you know what the wood will get.',
    f2t: 'Watch the job before the laser does',
    f2p: 'Play the whole toolpath, travel moves included, with an honest time estimate. Stop at any line and start the job from there after a power cut or a broken run.',
    f3t: 'Set up any GRBL laser in a minute',
    f3p: 'Pick your machine from the list or enter the bed size. Connect once and the app reads the work area, S max and laser mode straight from GRBL, and offers to fix laser mode if it is off. Keep as many machines as you have.',
    safeTitle: 'Checks before every job',
    safeText: 'The app refuses to start when something is off, instead of finding out halfway through a sheet of plywood.',
    checks: ['Machine idle and unlocked', 'Laser mode on ($32=1)', 'S max matches GRBL ($30)', 'Job inside the bed and travel limits', 'Your own checklist ticked'],
    stopNote: 'STOP holds the head first, then resets: the position is kept and the laser goes off.',
    codeNote: 'Plain, readable G-code',
    moreTitle: 'Also inside',
    more: [
      ['Import', 'SVG, DXF, PDF, AI, EPS, PNG, JPG, BMP and more; drag files straight in'],
      ['Arrange', 'Nesting, grid and circular arrays, align and distribute, boolean ops'],
      ['Text', 'Any Windows font, single-line fonts, text on a path, serial numbers from CSV'],
      ['Materials', 'Material library per machine, speed × power test grid'],
      ['Machine', 'Jog, framing with a visible beam, rotary for cups, macros, live overrides'],
      ['Everyday', 'Undo history, auto-save, recent projects, English, Tiếng Việt, Español, Deutsch'],
    ],
    filesTitle: 'Need something to cut?',
    filesText: 'CraftLover GRBL comes from Craft Lover, a small shop that sells laser cut file bundles and our own new designs.',
    filesBtn: 'Browse laser files',
    supportTitle: 'Free, and it stays free',
    supportText: 'CraftLover GRBL is built in a small workshop that cuts and engraves every day. If it saves you time, a coffee helps keep it going.',
    kofi: 'Buy me a coffee on Ko-fi',
    star: 'Star on GitHub',
  },
  vi: {
    eyebrow: 'GRBL 1.1 · Windows 10/11 · Giấy phép MIT',
    h1a: 'Thiết kế. Chạy khung.',
    h1b: 'Khắc.',
    lead: 'Phần mềm laser miễn phí cho máy khắc diode chạy GRBL. Vẽ hoặc nhập hình, đặt tốc độ và công suất theo từng màu, xem trước đường chạy rồi gửi xuống máy, tất cả trong một cửa sổ.',
    download: 'Tải về cho Windows',
    guide: 'Xem hướng dẫn',
    meta: 'Miễn phí mãi mãi · không cần tài khoản · chạy offline',
    worksWith: 'Làm cho những chiếc máy trên bàn xưởng của bạn',
    anyGrbl: 'hoặc bất kỳ bo mạch GRBL 1.1 nào',
    machinesLink: 'Xem danh sách máy',
    layersTitle: 'Mỗi màu là một việc',
    layersText: 'Mỗi màu trong bản thiết kế là một lớp với chế độ, tốc độ và công suất riêng. Các lớp chạy từ trên xuống, nên phần khắc xong trước khi chi tiết được cắt rời.',
    cols: ['Lớp', 'Chế độ', 'Tốc độ · CS', 'Dùng để'],
    layers: [
      ['Khắc ảnh', 'Ảnh', '3000 · 25%', 'Ảnh chân dung với Jarvis, Stucki hoặc Floyd–Steinberg, tự bỏ nền trắng.'],
      ['Khắc tô', 'Tô', '6000 · 40%', 'Chữ và logo đặc. Chỗ trống được chạy nhanh bằng G0.'],
      ['Khắc nét', 'Nét', '3000 · 30%', 'Đường viền mảnh, font nét đơn, chữ chạy theo đường cong.'],
      ['Cắt', 'Nét', '300 · 100%', 'Cắt đứt nhiều lượt, bù kerf, thổi khí theo lớp.'],
    ],
    f1t: 'Thấy từng chấm trước khi khắc',
    f1p: 'Trong cài đặt cắt, ảnh hiện đúng như laser sẽ khắc. Kéo thanh sáng, tương phản, gamma là ảnh xem trước đổi theo. Bật "Chấm thật" để thấy mỗi chấm một điểm ảnh, biết gỗ sẽ nhận được gì.',
    f2t: 'Xem máy chạy trước khi máy chạy',
    f2p: 'Phát lại toàn bộ đường chạy, kể cả đoạn di chuyển, kèm thời gian ước tính. Dừng ở dòng bất kỳ và chạy tiếp từ đó khi mất điện hay lỗi giữa chừng.',
    f3t: 'Thiết lập máy GRBL trong một phút',
    f3p: 'Chọn máy trong danh sách hoặc nhập kích thước bàn. Kết nối một lần là app đọc vùng làm việc, S max và laser mode từ GRBL, và đề nghị bật laser mode nếu đang tắt. Bao nhiêu máy cũng lưu được.',
    safeTitle: 'Kiểm tra trước mỗi lần chạy',
    safeText: 'App không cho chạy khi có gì đó sai, thay vì để bạn phát hiện ra khi tấm ván đã cháy một nửa.',
    checks: ['Máy rảnh và đã mở khoá', 'Laser mode đang bật ($32=1)', 'S max khớp với GRBL ($30)', 'Hình nằm trong bàn và hành trình máy', 'Danh sách kiểm tra của bạn đã tích đủ'],
    stopNote: 'DỪNG giữ đầu laser lại trước rồi mới reset: không mất vị trí và laser tắt ngay.',
    codeNote: 'G-code rõ ràng, đọc được',
    moreTitle: 'Còn có',
    more: [
      ['Nhập file', 'SVG, DXF, PDF, AI, EPS, PNG, JPG, BMP…; kéo thả thẳng vào app'],
      ['Sắp xếp', 'Xếp hình tiết kiệm vật liệu, nhân bản lưới và vòng tròn, căn chỉnh, phép toán hình'],
      ['Chữ', 'Mọi font Windows, font nét đơn, chữ theo đường, số thứ tự và dữ liệu từ CSV'],
      ['Vật liệu', 'Thư viện vật liệu theo máy, lưới thử tốc độ × công suất'],
      ['Điều khiển máy', 'Di chuyển, chạy khung bằng tia mờ, rotary khắc cốc, macro, chỉnh tốc độ khi đang chạy'],
      ['Hằng ngày', 'Hoàn tác, tự lưu, dự án gần đây, English, Tiếng Việt, Español, Deutsch'],
    ],
    filesTitle: 'Cần file để cắt?',
    filesText: 'CraftLover GRBL do Craft Lover làm, một cửa hàng nhỏ bán các bộ file cắt laser và mẫu mới do chúng tôi tự thiết kế.',
    filesBtn: 'Xem file laser',
    supportTitle: 'Miễn phí, và sẽ luôn miễn phí',
    supportText: 'CraftLover GRBL được làm trong một xưởng nhỏ ngày nào cũng cắt và khắc. Nếu app giúp bạn tiết kiệm thời gian, một ly cà phê sẽ giúp dự án đi tiếp.',
    kofi: 'Mời một ly cà phê trên Ko-fi',
    star: 'Gắn sao trên GitHub',
  },
};

const t = computed(() => (lang.value.startsWith('vi') ? T.vi : T.en));
const base = computed(() => (lang.value.startsWith('vi') ? '/vi/' : '/'));
const swatch = ['#333333', '#18a058', '#2f7cf6', '#e5243b'];
const brands = ['Sculpfun', 'Ortur', 'Atomstack', 'Creality Falcon', 'Longer', 'Two Trees', 'Comgrow', 'xTool', 'CNC 3018'];
const gcode = [
  ['M4 S0', 'dynamic power'],
  ['G0 X12.5 Y40', 'travel, laser off'],
  ['G1 X60 S600 F3000', 'engrave'],
  ['G1 X62.5 S0', 'overscan'],
  ['G0 X118', 'skip the blank gap'],
  ['G1 X120.5 S0', ''],
  ['G1 X171 S600', 'engrave'],
  ['M5 S0', 'laser off'],
];
</script>

<template>
  <div class="cl">
    <!-- Hero -->
    <section class="hero">
      <div class="bed" aria-hidden="true" />
      <div class="wrap hero-in">
        <p class="eyebrow">{{ t.eyebrow }}</p>
        <h1>
          {{ t.h1a }}<br />
          <span class="burn">{{ t.h1b }}<i class="beam" /></span>
        </h1>
        <p class="lead">{{ t.lead }}</p>
        <div class="cta">
          <a class="btn go" :href="DOWNLOAD"><span class="tri">▶</span> {{ t.download }}</a>
          <a class="btn ghost" :href="withBase(base + 'guide/')">{{ t.guide }}</a>
        </div>
        <p class="meta">{{ t.meta }}</p>
      </div>
      <div class="wrap shot-wrap">
        <figure class="window">
          <div class="titlebar"><span /><span /><span /><b>CraftLover GRBL</b></div>
          <img :src="withBase('/img/designer.webp')" alt="CraftLover GRBL designer" width="1424" height="861" />
        </figure>
      </div>
    </section>

    <!-- Machines -->
    <section class="wrap brands">
      <p class="label">{{ t.worksWith }}</p>
      <ul>
        <li v-for="b in brands" :key="b">{{ b }}</li>
        <li class="any">{{ t.anyGrbl }}</li>
      </ul>
      <a class="more-link" :href="withBase(base + 'guide/machines')">{{ t.machinesLink }} →</a>
    </section>

    <!-- Layers -->
    <section class="wrap split layers-sec">
      <div class="copy">
        <h2>{{ t.layersTitle }}</h2>
        <p>{{ t.layersText }}</p>
      </div>
      <div class="layer-table" role="table">
        <div class="lt-head" role="row">
          <span>#</span><span>{{ t.cols[0] }}</span><span>{{ t.cols[1] }}</span><span>{{ t.cols[2] }}</span>
        </div>
        <div v-for="(l, i) in t.layers" :key="l[0]" class="lt-row" role="row">
          <span class="n">{{ i + 1 }}</span>
          <span class="name"><i :style="{ background: swatch[i] }" />{{ l[0] }}</span>
          <span class="mode">{{ l[1] }}</span>
          <span class="sp">{{ l[2] }}</span>
          <span class="desc">{{ l[3] }}</span>
        </div>
      </div>
    </section>

    <!-- Feature: image engraving -->
    <section class="wrap feature">
      <div class="copy">
        <span class="tag" style="--c: #333333">01</span>
        <h2>{{ t.f1t }}</h2>
        <p>{{ t.f1p }}</p>
      </div>
      <img class="shot" :src="withBase('/img/image-engrave.webp')" alt="" loading="lazy" width="1099" height="718" />
    </section>

    <section class="wrap feature flip">
      <div class="copy">
        <span class="tag" style="--c: #2f7cf6">02</span>
        <h2>{{ t.f2t }}</h2>
        <p>{{ t.f2p }}</p>
      </div>
      <img class="shot" :src="withBase('/img/preview.webp')" alt="" loading="lazy" width="1148" height="800" />
    </section>

    <section class="wrap feature">
      <div class="copy">
        <span class="tag" style="--c: #18a058">03</span>
        <h2>{{ t.f3t }}</h2>
        <p>{{ t.f3p }}</p>
      </div>
      <img class="shot small" :src="withBase('/img/setup.webp')" alt="" loading="lazy" width="520" height="392" />
    </section>

    <!-- Safety + G-code -->
    <section class="safety">
      <div class="wrap split">
        <div class="copy">
          <h2>{{ t.safeTitle }}</h2>
          <p>{{ t.safeText }}</p>
          <ul class="checks">
            <li v-for="c in t.checks" :key="c">{{ c }}</li>
          </ul>
          <p class="note"><b class="stop">STOP</b> {{ t.stopNote }}</p>
        </div>
        <div class="code">
          <div class="code-top">job.gcode <span>{{ t.codeNote }}</span></div>
          <pre><code><span v-for="(g, i) in gcode" :key="i" class="ln"><span class="no">{{ i + 1 }}</span>{{ g[0].padEnd(22, ' ') }}<em v-if="g[1]">; {{ g[1] }}</em>
</span></code></pre>
        </div>
      </div>
    </section>

    <!-- More -->
    <section class="wrap more">
      <h2>{{ t.moreTitle }}</h2>
      <dl>
        <div v-for="m in t.more" :key="m[0]">
          <dt>{{ m[0] }}</dt>
          <dd>{{ m[1] }}</dd>
        </div>
      </dl>
    </section>

    <!-- Laser files from the Craft Lover shop -->
    <section class="wrap support">
      <div>
        <h2>{{ t.filesTitle }}</h2>
        <p>{{ t.filesText }}</p>
      </div>
      <div class="cta">
        <a class="btn go" :href="FILES" target="_blank" rel="noopener">{{ t.filesBtn }}</a>
      </div>
    </section>

    <!-- Support -->
    <section class="wrap support">
      <div>
        <h2>{{ t.supportTitle }}</h2>
        <p>{{ t.supportText }}</p>
      </div>
      <div class="cta">
        <a class="btn kofi" :href="KOFI" target="_blank" rel="noopener">☕ {{ t.kofi }}</a>
        <a class="btn ghost" :href="REPO" target="_blank" rel="noopener">★ {{ t.star }}</a>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cl {
  color: var(--cl-text);
  background: var(--cl-bg);
  overflow: hidden;
}
.wrap {
  max-width: 1160px;
  margin: 0 auto;
  padding: 0 24px;
}
h1,
h2 {
  letter-spacing: -0.02em;
  font-weight: 800;
  border: 0;
  margin: 0;
  padding: 0;
}
h2 {
  font-size: clamp(26px, 3.2vw, 36px);
  line-height: 1.15;
}
p {
  color: var(--cl-muted);
  line-height: 1.65;
}

/* ---------- Hero: the laser bed ---------- */
.hero {
  position: relative;
  padding: 72px 0 0;
}
.bed {
  position: absolute;
  inset: 0 0 30% 0;
  background-image:
    linear-gradient(var(--cl-grid-major) 1px, transparent 1px),
    linear-gradient(90deg, var(--cl-grid-major) 1px, transparent 1px),
    linear-gradient(var(--cl-grid) 1px, transparent 1px),
    linear-gradient(90deg, var(--cl-grid) 1px, transparent 1px);
  background-size: 100px 100px, 100px 100px, 10px 10px, 10px 10px;
  background-position: -1px -1px;
  mask-image: radial-gradient(ellipse 70% 80% at 50% 0%, #000 30%, transparent 75%);
  -webkit-mask-image: radial-gradient(ellipse 70% 80% at 50% 0%, #000 30%, transparent 75%);
  pointer-events: none;
}
.hero-in {
  position: relative;
  text-align: center;
}
.eyebrow {
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  letter-spacing: 0.04em;
  color: var(--cl-muted);
  margin: 0 0 18px;
}
h1 {
  font-size: clamp(40px, 6.6vw, 76px);
  line-height: 1.04;
}
.burn {
  position: relative;
  display: inline-block;
  color: var(--cl-laser);
}
/* The beam draws a line under "Burn it." once, like a cut */
.beam {
  position: absolute;
  left: 0;
  bottom: 0.02em;
  height: 3px;
  width: 100%;
  background: var(--cl-laser);
  box-shadow: 0 0 10px 1px rgba(229, 36, 59, 0.75);
  transform-origin: left;
  animation: cut 1.4s 0.4s cubic-bezier(0.6, 0, 0.3, 1) both;
}
.beam::after {
  content: '';
  position: absolute;
  right: -4px;
  top: -3px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 0 12px 4px rgba(255, 90, 90, 0.9);
  animation: spark 1.4s 0.4s both;
}
@keyframes cut {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}
@keyframes spark {
  0%,
  90% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
.lead {
  max-width: 640px;
  margin: 22px auto 0;
  font-size: 18px;
}
.cta {
  display: flex;
  gap: 12px;
  justify-content: center;
  flex-wrap: wrap;
  margin-top: 30px;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 22px;
  border-radius: 7px;
  font-weight: 600;
  font-size: 15px;
  text-decoration: none !important;
  border: 1px solid var(--cl-line);
  color: var(--cl-text) !important;
  transition: transform 0.15s, background 0.15s;
}
.btn:hover {
  transform: translateY(-1px);
}
.btn.go {
  background: var(--cl-go);
  border-color: var(--cl-go);
  color: #fff !important;
}
.btn.go:hover {
  background: #1bb463;
}
.tri {
  font-size: 11px;
}
.btn.ghost {
  background: var(--cl-panel);
}
.btn.kofi {
  background: #ff5e5b;
  border-color: #ff5e5b;
  color: #fff !important;
}
.meta {
  margin-top: 14px;
  font-size: 13px;
}
.shot-wrap {
  position: relative;
  margin-top: 52px;
}
.window {
  margin: 0;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--cl-line);
  background: #1b1d22;
  box-shadow:
    0 30px 80px -20px rgba(0, 0, 0, 0.55),
    0 0 0 1px rgba(255, 255, 255, 0.02);
}
.titlebar {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  background: #15171b;
  border-bottom: 1px solid #2a2d34;
}
.titlebar span {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #343842;
}
.titlebar b {
  margin-left: 10px;
  font: 500 12px var(--vp-font-family-base);
  color: #8b93a1;
}
.window img {
  display: block;
  width: 100%;
  height: auto;
}

/* ---------- Brands ---------- */
.brands {
  text-align: center;
  padding-top: 64px;
  padding-bottom: 24px;
}
.label {
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin: 0 0 16px;
}
.brands ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px 26px;
}
.brands li {
  font-weight: 700;
  font-size: 18px;
  color: var(--cl-text);
  opacity: 0.75;
}
.brands li.any {
  font-weight: 400;
  font-size: 15px;
  font-family: var(--vp-font-family-mono);
  opacity: 0.6;
  align-self: center;
}
.more-link {
  display: inline-block;
  margin-top: 14px;
  font-size: 14px;
}

/* ---------- Layers table, styled like the app ---------- */
.split {
  display: grid;
  grid-template-columns: 1fr 1.25fr;
  gap: 56px;
  align-items: center;
}
.layers-sec {
  padding-top: 96px;
}
.copy p {
  font-size: 16.5px;
  margin-top: 14px;
}
.layer-table {
  background: var(--cl-panel);
  border: 1px solid var(--cl-line);
  border-radius: 10px;
  padding: 8px;
  font-size: 14px;
}
.lt-head,
.lt-row {
  display: grid;
  grid-template-columns: 26px 1.2fr 0.6fr 0.9fr;
  gap: 4px 10px;
  align-items: center;
  padding: 8px 10px;
}
.lt-head {
  font-size: 12px;
  color: var(--cl-muted);
}
.lt-row {
  border-radius: 6px;
  border-top: 1px solid var(--cl-line);
}
.lt-row:hover {
  background: rgba(47, 124, 246, 0.08);
}
.lt-row .n {
  color: var(--cl-muted);
}
.lt-row .name {
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}
.lt-row .name i {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  flex: none;
}
.lt-row .mode {
  font-size: 13px;
  border: 1px solid var(--cl-line);
  border-radius: 4px;
  padding: 1px 8px;
  justify-self: start;
}
.lt-row .sp {
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  color: var(--cl-muted);
}
.lt-row .desc {
  grid-column: 2 / -1;
  color: var(--cl-muted);
  font-size: 13.5px;
  line-height: 1.5;
}

/* ---------- Features ---------- */
.feature {
  display: grid;
  grid-template-columns: 0.8fr 1.4fr;
  gap: 56px;
  align-items: center;
  padding-top: 110px;
}
.feature.flip {
  grid-template-columns: 1.4fr 0.8fr;
}
.feature.flip .copy {
  order: 2;
}
.tag {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  color: var(--cl-muted);
  margin-bottom: 14px;
}
.tag::before {
  content: '';
  width: 12px;
  height: 12px;
  border-radius: 3px;
  background: var(--c);
}
.shot {
  width: 100%;
  height: auto;
  border-radius: 10px;
  border: 1px solid var(--cl-line);
  box-shadow: 0 24px 60px -24px rgba(0, 0, 0, 0.5);
}
.shot.small {
  max-width: 520px;
  justify-self: center;
}

/* ---------- Safety ---------- */
.safety {
  margin-top: 120px;
  padding: 90px 0;
  background: var(--vp-c-bg-alt, #17191d);
  border-top: 1px solid var(--cl-line);
  border-bottom: 1px solid var(--cl-line);
}
.checks {
  list-style: none;
  padding: 0;
  margin: 22px 0 0;
}
.checks li {
  position: relative;
  padding: 7px 0 7px 30px;
  font-weight: 500;
}
.checks li::before {
  content: '✓';
  position: absolute;
  left: 0;
  top: 7px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 12px;
  color: #fff;
  background: var(--cl-go);
}
.note {
  margin-top: 20px;
  font-size: 14.5px;
}
.stop {
  display: inline-block;
  background: var(--cl-laser);
  color: #fff;
  font-size: 11px;
  font-weight: 800;
  padding: 2px 7px;
  border-radius: 4px;
  margin-right: 6px;
  letter-spacing: 0.04em;
}
.code {
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #2a2d34;
  background: #111317;
}
.code-top {
  display: flex;
  justify-content: space-between;
  padding: 10px 16px;
  font: 500 12.5px var(--vp-font-family-mono);
  color: #c9ced8;
  border-bottom: 1px solid #23262d;
  background: #15171b;
}
.code-top span {
  color: #6c7482;
  font-family: var(--vp-font-family-base);
}
.code pre {
  margin: 0;
  padding: 16px 18px 18px;
  overflow-x: auto;
  font: 13.5px/1.75 var(--vp-font-family-mono);
  color: #e6e8ec;
}
.code .ln {
  display: block;
}
.code .no {
  display: inline-block;
  width: 28px;
  color: #4a505c;
  user-select: none;
}
.code em {
  font-style: normal;
  color: #6c7482;
}

/* ---------- More ---------- */
.more {
  padding-top: 100px;
}
.more dl {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 0 56px;
  margin: 26px 0 0;
}
.more dt {
  font-weight: 700;
  padding-top: 18px;
  border-top: 1px solid var(--cl-line);
}
.more dd {
  margin: 4px 0 0;
  color: var(--cl-muted);
  line-height: 1.6;
  padding-bottom: 18px;
}

/* ---------- Support ---------- */
.support {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 32px;
  margin-top: 100px;
  margin-bottom: 90px;
  padding-top: 48px;
  padding-bottom: 48px;
  border-top: 1px solid var(--cl-line);
}
.support p {
  max-width: 560px;
  margin-top: 10px;
}
.support .cta {
  margin: 0;
  flex: none;
}

@media (max-width: 860px) {
  .hero {
    padding-top: 44px;
  }
  .split,
  .feature,
  .feature.flip {
    grid-template-columns: 1fr;
    gap: 28px;
  }
  .feature.flip .copy {
    order: 0;
  }
  .feature {
    padding-top: 72px;
  }
  .more dl {
    grid-template-columns: 1fr;
  }
  .support {
    flex-direction: column;
    align-items: flex-start;
  }
  .support .cta {
    justify-content: flex-start;
  }
  .lt-head,
  .lt-row {
    grid-template-columns: 22px 1fr auto;
  }
  .lt-head span:nth-child(4),
  .lt-row .sp {
    display: none;
  }
}
</style>
