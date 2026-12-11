// Copia as bibliotecas de terceiros (CesiumJS, Turf) para src/renderer/vendor
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const vendor = path.join(root, 'src', 'renderer', 'vendor');
fs.rmSync(vendor, { recursive: true, force: true });
fs.mkdirSync(vendor, { recursive: true });
fs.cpSync(path.join(root, 'node_modules', 'cesium', 'Build', 'Cesium'), path.join(vendor, 'cesium'), { recursive: true });
fs.copyFileSync(path.join(root, 'node_modules', '@turf', 'turf', 'turf.min.js'), path.join(vendor, 'turf.min.js'));
console.log('vendor ok');
