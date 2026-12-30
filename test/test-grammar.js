'use strict';

// 校验 TextMate 语法、片段与文件关联是否与 TinyPHPGrammar 对齐。
// Run: node test/test-grammar.js

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const grammar = JSON.parse(fs.readFileSync(path.join(root, 'syntaxes/tinyphp.tmLanguage.json'), 'utf8'));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const languageConfig = JSON.parse(fs.readFileSync(path.join(root, 'language-configuration.json'), 'utf8'));
const snippets = JSON.parse(fs.readFileSync(path.join(root, 'snippets/tinyphp.json'), 'utf8'));

let passed = 0;
let failed = 0;
function assert(condition, name, detail) {
    if (condition) { passed++; console.log(`  PASS: ${name}`); }
    else { failed++; console.log(`  FAIL: ${name} — ${detail || ''}`); }
}

function repoStrings(key) {
    const repo = grammar.repository[key] || { patterns: [] };
    return (repo.patterns || []).flatMap(p => [p.match, p.begin, p.end].filter(Boolean));
}

function patternFor(key, needle) {
    return (grammar.repository[key].patterns || []).find(p =>
        [p.match, p.begin].some(s => s && s.includes(needle)));
}

function notAnywhereInGrammar(needles, label) {
    const all = JSON.stringify(grammar);
    for (const needle of needles) {
        assert(!all.includes(needle), `${label}: 不含 ${needle}`, '仍然出现在语法定义中');
    }
}

console.log('\n[1] 文件关联只接受 .tp');
assert(JSON.stringify(grammar.fileTypes) === '["tp"]', 'TextMate fileTypes = ["tp"]', JSON.stringify(grammar.fileTypes));
const lang = packageJson.contributes.languages[0];
assert(JSON.stringify(lang.extensions) === '[".tp"]', 'VS Code language extensions = [".tp"]', JSON.stringify(lang.extensions));
assert(lang.filenames === undefined, '不再注册 tphp.php 文件名', JSON.stringify(lang.filenames));
assert(packageJson.contributes.grammars[0].embeddedLanguages === undefined, '不再嵌入 HTML/CSS/JS', 'embeddedLanguages 仍存在');
assert(JSON.stringify(packageJson.contributes.configuration.properties['tinyphp.files.associations'].default) === '["*.tp"]',
    '默认文件关联只有 *.tp', JSON.stringify(packageJson.contributes.configuration.properties['tinyphp.files.associations'].default));
assert(!JSON.stringify(languageConfig.folding).includes('#'), '折叠标记不含 #region', JSON.stringify(languageConfig.folding));

console.log('\n[2] 语法定义不含规范外结构');
for (const key of ['php-tag', 'annotations', 'c-interop', 'cstruct-fields', 'generic-array-type']) {
    assert(!grammar.repository[key], `仓库中无 ${key} 模式`, '仍存在');
}
assert(grammar.repository.preprocessor, '预处理指令模式存在（18.与C互操作 §4）');
notAnywhereInGrammar([
    '<?php', '#pragma', '#import', 'C->', 'phpc_', '__LINE__', 'DIRECTORY_SEPARATOR',
    'PREG_', 'while', 'foreach', 'switch', 'trait', 'yield', 'try', 'catch',
    'mixed', 'callable', 'iterable', 'never', '\\?\\?', '===', '\\*\\*', '\\.='
], '全局');

console.log('\n[3] 规范内结构可匹配');
const control = patternFor('keywords', 'if|else|match|for');
assert(control && new RegExp(control.match).test('match (x)'), 'match 关键字可匹配');
assert(control && !new RegExp(control.match).test('while (x)'), 'while 不匹配控制关键字');
assert(control && !new RegExp(control.match).test('elseif (x)'), 'elseif 不在规范词表');

const types = patternFor('types', 'i8');
assert(types && new RegExp(types.match).test('f64'), 'f64 是基本类型');
assert(types && new RegExp(types.match).test('u64'), 'u64 是基本类型');
assert(types && !new RegExp(types.match).test('mixed'), 'mixed 不是基本类型');

const nullable = patternFor('operators', '(?=[A-Za-z_(])');
assert(nullable && new RegExp(nullable.match).test('?int'), '?T 可空前缀可匹配');
assert(nullable && !new RegExp(nullable.match).test('? int'), '? 与类型之间不能有空格（由诊断负责）');

const pipe = patternFor('operators', '\\|>|##');
assert(pipe && new RegExp(pipe.match).test('|>'), '管道 |> 可匹配');
assert(pipe && new RegExp(pipe.match).test('##'), '占位符 ## 可匹配');

const membership = patternFor('operators', '!in');
assert(membership && new RegExp(membership.match).test('!in'), '!in 可匹配');
assert(membership && new RegExp(membership.match).test('in'), 'in 可匹配');

const fallback = patternFor('keywords', '\\bor\\b');
assert(fallback && new RegExp(fallback.match).test('or {'), 'or { 兜底块可匹配');

const retType = patternFor('type-declarations', '(!|\\?)?');
assert(retType && new RegExp(retType.match).test('): !void {'), ': !void 可匹配');
assert(retType && new RegExp(retType.match).test('): ?int {'), ': ?int 可匹配');

const constDecl = patternFor('constant-declarations', '[A-Za-z_][A-Za-z0-9_]*');
assert(constDecl && new RegExp(constDecl.match).test('const NAME:string = "x";'), '常量 [const] NAME[:Type] 可匹配');

const memberConst = patternFor('type-declarations', '(const)');
assert(memberConst && new RegExp(memberConst.match).test('    public string NAME = "x";'), '类常量 可见性+类型+const 可匹配');
assert(memberConst && new RegExp(memberConst.match).test('    public LEGS = 4;'), '无类型类常量可匹配');
assert(memberConst && !new RegExp(memberConst.match).test('    return $x;'), 'return $x 不误判为类常量');
assert(memberConst && !new RegExp(memberConst.match).test('    if ($x) {'), 'if 不误判为类常量');
const memberProp = patternFor('type-declarations', ')?(\\$[A-Za-z_]');
assert(memberProp && new RegExp(memberProp.match).test('    public string $name = "x";'), '类属性可匹配');

const heredoc = patternFor('strings', '<<<');
assert(heredoc && new RegExp(heredoc.match).test('<<<EOF'), 'heredoc 可匹配');

console.log('\n[4] 片段不含规范外语法');
const snippetText = JSON.stringify(snippets);
for (const bad of ['trait', 'foreach', 'while', 'switch', 'try', 'throw', 'echo', 'yield']) {
    assert(!new RegExp(`\\b${bad}\\b`).test(snippetText), `片段不含 ${bad}`, '仍有片段使用规范外语法');
}
for (const bad of ['list(', 'C->', '#include', '??', '<?php']) {
    assert(!snippetText.includes(bad), `片段不含 ${bad}`, '仍有片段使用规范外语法');
}
assert(snippets['Typed function'].body.join('\n').includes('\\$${2:value}: ${3:int}'), '函数片段为 name-first 强制参数类型 $value: int');
assert(snippets['Typed variable'].body.includes('\\$${1:name}:${2:int}'), '变量片段用冒号标注类型');

console.log(`\n${'='.repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
console.log(`${'='.repeat(50)}`);
process.exit(failed > 0 ? 1 : 0);
