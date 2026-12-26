// seat.html is a standalone iframe, so webpack does not package its imports.
const fs = require('node:fs');
const path = require('node:path');
const files = {
  'fabric.min.js': 'seat-fabric/dist/fabric.min.js',
  'jquery.min.js': 'jquery/dist/jquery.min.js',
  'bootstrap.min.js': 'seat-bootstrap/dist/js/bootstrap.min.js',
  'bootstrap.min.css': 'seat-bootstrap/dist/css/bootstrap.min.css',
  'nouislider.min.js': 'nouislider/dist/nouislider.min.js',
  'nouislider.min.css': 'nouislider/dist/nouislider.min.css',
  'bootstrap-icons.min.css': 'bootstrap-icons/font/bootstrap-icons.min.css',
  'fonts/bootstrap-icons.woff2': 'bootstrap-icons/font/fonts/bootstrap-icons.woff2',
  'fonts/bootstrap-icons.woff': 'bootstrap-icons/font/fonts/bootstrap-icons.woff',
};
if (require.main === module) {
  for (const [name, source] of Object.entries(files)) {
    const dest = path.join('public/pos-assets', name);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.copyFileSync(path.join('node_modules', source), dest);
  }
}
module.exports = Object.keys(files).map(name => '/pos-assets/' + name);
