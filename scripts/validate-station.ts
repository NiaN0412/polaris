// 用法：npm run validate [-- path/to/station.json]
import { readFileSync } from 'node:fs';
import { loadStation, validateStation, type RawStation } from '@polaris/core';

const file = process.argv[2] ?? 'data/station.sample.json';
const station = loadStation(JSON.parse(readFileSync(file, 'utf8')) as RawStation);
const issues = validateStation(station);

console.log(`${file}：${station.nodes.length} 個節點、${station.edges.length} 條邊`);
for (const i of issues) console.log(`${i.level === 'error' ? '✗' : '!'} ${i.msg}`);
const errors = issues.filter(i => i.level === 'error').length;
console.log(errors ? `\n${errors} 個錯誤` : '\n✓ 通過驗證');
process.exit(errors ? 1 : 0);
