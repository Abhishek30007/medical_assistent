// Copies the OCR engine (Tesseract.js) and English language data into www/vendor/tesseract
// so the pill scanner works with no internet. Used by the APK build; run locally with
// `npm run vendor:ocr` after `npm install`.
const fs = require('fs');
const path = require('path');
const https = require('https');

const OUT = path.join(__dirname, '..', 'www', 'vendor', 'tesseract');
const LANG_URL = 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz';
const nm = (...p) => path.join(__dirname, '..', 'node_modules', ...p);

fs.mkdirSync(path.join(OUT, 'core'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'lang'), { recursive: true });

for (const f of ['tesseract.min.js', 'worker.min.js']) fs.copyFileSync(nm('tesseract.js', 'dist', f), path.join(OUT, f));
// Only the LSTM engine builds are needed (createWorker('eng', 1) uses LSTM).
const cores = fs.readdirSync(nm('tesseract.js-core')).filter((f) => /^tesseract-core(-simd)?-lstm\.wasm(\.js)?$/.test(f));
for (const f of cores) fs.copyFileSync(nm('tesseract.js-core', f), path.join(OUT, 'core', f));

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) return resolve(download(res.headers.location, dest, redirects + 1));
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', reject);
  });
}

download(LANG_URL, path.join(OUT, 'lang', 'eng.traineddata.gz')).then(() => {
  const size = (f) => (fs.statSync(f).size / 1e6).toFixed(1);
  console.log(`OCR bundled in www/vendor/tesseract: core ${cores.join(', ')}; eng data ${size(path.join(OUT, 'lang', 'eng.traineddata.gz'))} MB`);
  const cvSrc = nm('@techstark', 'opencv-js', 'dist', 'opencv.js');
  if (fs.existsSync(cvSrc)) {
    const cvOut = path.join(__dirname, '..', 'www', 'vendor', 'opencv');
    fs.mkdirSync(cvOut, { recursive: true });
    fs.copyFileSync(cvSrc, path.join(cvOut, 'opencv.js'));
    console.log(`OpenCV bundled in www/vendor/opencv: opencv.js ${size(path.join(cvOut, 'opencv.js'))} MB`);
  }
}).catch((e) => { console.error(e.message); process.exit(1); });
