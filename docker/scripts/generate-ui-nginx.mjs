import { readFileSync, writeFileSync } from 'fs';
import { parseYaml } from './yaml.mjs';

const config = parseYaml(readFileSync('docker/config/ui.yaml', 'utf8'));
const template = readFileSync('docker/ui/nginx.conf.template', 'utf8');

const rendered = template
  .replaceAll('${UI_PORT}', String(config.port))
  .replaceAll('${ADMIN_API_SERVICE_HOST}', config.controlPlane.host)
  .replaceAll('${ADMIN_API_SERVICE_PORT}', String(config.controlPlane.port));

writeFileSync('docker/ui/nginx.conf.generated', rendered);
console.log(
  'Generated docker/ui/nginx.conf.generated from docker/config/ui.yaml'
);
