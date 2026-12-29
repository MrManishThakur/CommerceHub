import { writeFileSync } from 'node:fs';
import { buildCollection } from './postman';

const FILE = 'docs/postman/CommerceHub.postman_collection.json';
writeFileSync(FILE, `${JSON.stringify(buildCollection(), null, 2)}\n`);
console.log(`Saved ${FILE}`);
