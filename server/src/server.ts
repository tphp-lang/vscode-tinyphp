'use strict';

import {
    createConnection,
    TextDocuments,
    Diagnostic,
    DiagnosticSeverity,
    DiagnosticTag,
    InitializeParams,
    DidChangeConfigurationNotification,
    CompletionItem,
    CompletionItemKind,
    TextDocumentPositionParams,
    TextDocumentSyncKind,
    InitializeResult,
    Hover,
    MarkupKind,
    DocumentSymbolParams,
    SymbolInformation,
    SymbolKind,
    Location,
    Range,
    Position,
    SignatureHelp,
    SignatureInformation,
    ParameterInformation,
    Definition,
    InlayHint,
    InlayHintParams,
    InlayHintKind,
    SemanticTokens,
    SemanticTokensParams,
    uinteger
} from 'vscode-languageserver/node';

import {
    TextDocument
} from 'vscode-languageserver-textdocument';

import * as TinyPHP from './tinyphp-parser';
import * as CustomDocs from './custom-docs';
import { formatDocument, formatRange } from './tinyphp-formatter';

// Create a connection for the server
let connection = createConnection();

// Create a simple text document manager
let documents: TextDocuments<TextDocument> = new TextDocuments(TextDocument);

let hasConfigurationCapability = false;
let hasWorkspaceFolderCapability = false;
let hasDiagnosticRelatedInformationCapability = false;

connection.onInitialize((params: InitializeParams) => {
    let capabilities = params.capabilities;

    hasConfigurationCapability = !!(
        capabilities.workspace && !!capabilities.workspace.configuration
    );
    hasWorkspaceFolderCapability = !!(
        capabilities.workspace && !!capabilities.workspace.workspaceFolders
    );
    hasDiagnosticRelatedInformationCapability = !!(
        capabilities.textDocument &&
        capabilities.textDocument.publishDiagnostics &&
        capabilities.textDocument.publishDiagnostics.relatedInformation
    );

    const result: InitializeResult = {
        capabilities: {
            textDocumentSync: TextDocumentSyncKind.Full,
            // Completion support
            completionProvider: {
                resolveProvider: true,
                triggerCharacters: ['$', '>', '\\', ':']
            },
            // Hover support
            hoverProvider: true,
            // Signature help
            signatureHelpProvider: {
                triggerCharacters: ['(', ','],
                retriggerCharacters: [',']
            },
            // Document symbols
            documentSymbolProvider: true,
            // Go to definition
            definitionProvider: true,
            // Find references
            referencesProvider: false,
            // Formatting
            documentFormattingProvider: true,
            documentRangeFormattingProvider: true,
            // Inlay hints (grey type annotations)
            inlayHintProvider: true,
            // Semantic tokens：现代主题（Dark+ 等）的函数名/类型色主要来自语义高亮，
            // 纯 TextMate 的 entity.name.function 在多数主题无配色规则（截图实测函数名发白）
            semanticTokensProvider: {
                legend: { tokenTypes: SEMANTIC_TOKEN_TYPES, tokenModifiers: [] },
                full: true
            }
        }
    };

    if (hasWorkspaceFolderCapability) {
        result.capabilities.workspace = {
            workspaceFolders: {
                supported: true
            }
        };
    }

    return result;
});

connection.onInitialized(() => {
    if (hasConfigurationCapability) {
        // Register for all configuration changes
        connection.client.register(
            DidChangeConfigurationNotification.type,
            undefined
        );
    }
    rebuildCustomDocIndex().catch(() => {});
    if (hasWorkspaceFolderCapability) {
        connection.workspace.onDidChangeWorkspaceFolders(_event => {
            connection.console.log('Workspace folder change event received.');
        });
    }
});

// ---- Document validation / Diagnostics ----

documents.onDidChangeContent(change => {
    validateTextDocument(change.document);
    // 当前文档的 docblock 改动实时反映到 hover 索引
    if (change.document.languageId === 'tinyphp' || change.document.uri.endsWith('.tp')) {
        CustomDocs.indexDocument(change.document.uri, change.document.getText());
    }
});

documents.onDidOpen(change => {
    validateTextDocument(change.document);
    if (change.document.languageId === 'tinyphp' || change.document.uri.endsWith('.tp')) {
        CustomDocs.indexDocument(change.document.uri, change.document.getText());
    }
});

documents.onDidSave(change => {
    validateTextDocument(change.document);
    // 保存后工作目录里其他文件的注解可能变化，后台重建
    rebuildCustomDocIndex().catch(() => {});
});

async function validateTextDocument(textDocument: TextDocument): Promise<void> {
    let settings = await getDocumentSettings(textDocument.uri);
    if (!settings.diagnostics.enable) {
        connection.sendDiagnostics({ uri: textDocument.uri, diagnostics: [] });
        return;
    }

    let text = textDocument.getText();
    let lines = text.split(/\r?\n/);
    let diagnostics: Diagnostic[] = [];

    // 规范外的 PHP/C 语法：只报错，不提供补全/高亮
    const forbidden: { re: RegExp; message: string }[] = [
        {
            re: /\b(?:while|do|foreach|switch|try|catch|finally|throw|yield|trait|echo|global|unset|die|exit|list|final|abstract|readonly|declare|eval|(?<!#)include|require|call_user_func(?:_array)?|assert|create_function|compact|extract|debug_backtrace|get_defined_vars|func_get_args)\b/g,
            message: '该关键字/函数不在 TinyPHP 语法规范内。控制流只有 if/match/for，错误用 ?T / !T + or { }，输出用 print/println/printf。'
        },
        {
            re: /\$GLOBALS\b|\bClosure::(?:bind|call|fromCallable)\b|__COMPILER_HALT_OFFSET__/g,
            message: 'PHP 超全局/闭包重绑定/魔术常量不属于 TinyPHP 语法。'
        },
        {
            re: /(?<!\|)\|(?!\||>|=)|(?<!&)\^(?!=)|(?<!<)<<(?!<)|(?<!>)>>(?!>)/g,
            message: '位运算符不在 TinyPHP 规范内（16.运算符 §不支持的运算符）。'
        },
        {
            re: /\?\?=?|===|!==|<=>|\*\*|\.=|\?:/g,
            message: '该运算符不在 TinyPHP 规范内（16.运算符 §不支持的运算符）。'
        }
    ];

    // 类型前缀边界：?T 必须紧贴 T；前缀不可组合；常量不可可空
    const typeErrors: { re: RegExp; message: string }[] = [
        { re: /[!?]\s*[?!](?=[A-Za-z_(])/g, message: '? 与 ! 不能组合成类型前缀（14.可空类型）。' },
        { re: /\?\s*void\b|\bvoid\s*\?/g, message: 'void 不是值类型，不能构成 ?void（05.基本类型）。' },
        { re: /:\s*\?(?=\s*(?:;|\{|$))/g, message: '单独的 ? 不是合法类型，需写 ?T 或 !T（04.函数 §返回类型）。' },
        { re: /(?<=[:,(=])\s*\?\s+(?=[A-Za-z_(])/g, message: '? 必须紧贴类型名，不能写 "? int"（14.可空类型）。' },
        { re: /\?[A-Za-z_][\w\\]*(?:\[\])*\s*&\s*\$/g, message: '引用参数不能是可空类型（16.运算符 §引用不能做的事）。' },
        { re: /&\s*[A-Za-z_][\w\\]*(?:\[\])*\s*&\s*\$/g, message: '指针不得再作引用参数：&int &$x 编译错误（18.与C互操作 §取地址）。' },
        { re: /&\s*\.\.\.\s*\$|\.\.\.\s*[A-Za-z_][\w\\]*\s*&/g, message: '引用与可变参数不能组合（16.运算符 §引用不能做的事）。' },
        { re: /\d\s*\.\.\.|\$\w+\s*\.\.\./g, message: '「...」不是区间运算符，闭区间写作 ..（16.运算符 §区间）。' }
    ];

    let classBraceLevel = -1;
    let classKind = '';
    let braceDepth = 0;
    const commentState = { inBlockComment: false };

    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        let code = stripCommentsAndStrings(line, commentState);

        // PHP 标签：规范明确不需要 <?php ?>，也没有游离代码
        for (let m of line.matchAll(/<\?(?:php\b|=)|<\?(?!php|=)|\?>/gi)) {
            pushDiag(diagnostics, i, m.index!, m[0].length, DiagnosticSeverity.Error,
                'TinyPHP 文件不需要 <?php ?> 包裹，也没有游离代码（01.语法）。');
        }

        // 规范外词表/运算符
        for (let rule of forbidden) {
            for (let m of code.matchAll(rule.re)) {
                pushDiag(diagnostics, i, line.indexOf(m[0], m.index!), m[0].length, DiagnosticSeverity.Error, rule.message);
            }
        }
        for (let rule of typeErrors) {
            for (let m of code.matchAll(rule.re)) {
                pushDiag(diagnostics, i, line.indexOf(m[0], m.index!), m[0].length, DiagnosticSeverity.Error, rule.message);
            }
        }

        // 函数参数类型必填（04.函数 §参数）：可变参数 ...type $rest 与引用 type &$a 同理
        // (?<!\$) 排除 $fn(...) 回调调用——否则 $fn($buf, $n) 的实参会被误判为函数参数
        let sig = code.match(/(?:\bfunction\s+\w*|(?<!\$)\bfn)\s*\(([^)]*)\)/);
        if (sig) {
            let paramsStr = sig[1];
            for (let m of paramsStr.matchAll(/(?:^|,)\s*(\.\.\.)?\s*&?\s*(\$[A-Za-z_]\w*)/g)) {
                let name = m[2];
                let pos = line.indexOf(name, line.indexOf('('));
                if (pos !== -1) {
                    pushDiag(diagnostics, i, pos, name.length, DiagnosticSeverity.Error,
                        `参数 ${name} 缺少类型。TinyPHP 要求参数类型必填，如 int ${name}。`);
                }
            }
        }

        // 构造/析构函数不写返回类型（12.类）
        let ctorReturn = code.match(/\bfunction\s+(__construct|__destruct)\s*\([^)]*\)\s*:/);
        if (ctorReturn) {
            let pos = line.indexOf(ctorReturn[1]);
            pushDiag(diagnostics, i, pos, ctorReturn[1].length, DiagnosticSeverity.Error,
                '构造函数和析构函数不写返回类型（12.类）。');
        }

        // 常量名首字母必须大写；常量不可可空（07.常量）。(?!>) 排除 match 模式箭头 else =>（09.控制流）
        let constName = code.match(/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=(?!>)/);
        if (constName) {
            let pos = line.indexOf(constName[1]);
            pushDiag(diagnostics, i, pos, constName[1].length, DiagnosticSeverity.Error,
                '常量名首字母必须大写；小写标识符按变量处理（07.常量）。');
        }
        if (/\bconst\s+[A-Z]\w*\s*:\s*\?/.test(code)) {
            let pos = line.search(/\bconst\s+[A-Z]\w*\s*:\s*\?/);
            pushDiag(diagnostics, i, pos, 1, DiagnosticSeverity.Error,
                '常量不允许可空类型（07.常量）。');
        }
        // 类体内 const 必须后置： [可见性] [type] [const] NAME
        if (classBraceLevel >= 0 && braceDepth === classBraceLevel + 1 && /^\s*const\s+[A-Z]/.test(code)) {
            let pos = line.indexOf('const');
            pushDiag(diagnostics, i, pos, 5, DiagnosticSeverity.Error,
                '类常量写作 [可见性] [type] [const] NAME = 值;，const 不在最前（12.类）。');
        }

        // 类常量名首字母必须大写（12.类 / 07.常量）
        if (classBraceLevel >= 0 && braceDepth === classBraceLevel + 1) {
            let classConst = code.match(/^\s*(?:public|protected|private)\s+(?:[A-Za-z_]\w*\s+)?([a-z]\w*)\s*=/);
            if (classConst) {
                let pos = line.indexOf(classConst[1]);
                pushDiag(diagnostics, i, pos, classConst[1].length, DiagnosticSeverity.Error,
                    '类常量名首字母必须大写（12.类）。');
            }
            if (classKind === 'struct' && /\bfunction\s+__destruct\b/.test(code)) {
                let pos = line.indexOf('__destruct');
                pushDiag(diagnostics, i, pos, 10, DiagnosticSeverity.Error,
                    'struct 禁止析构函数 __destruct（17.结构体）。');
            }
            // enum 禁止属性与构造/析构函数（11.枚举：只能有 case/常量/方法/静态方法）
            if (classKind === 'enum') {
                if (/^\s*(?:public|protected|private)\b[^;{}]*\$/.test(code)) {
                    let pos = line.search(/\$/);
                    pushDiag(diagnostics, i, pos, 1, DiagnosticSeverity.Error,
                        'enum 不支持属性，只能有 case、常量与方法（11.枚举）。');
                }
                let enumMagic = code.match(/\bfunction\s+__(construct|destruct)\b/);
                if (enumMagic) {
                    let pos = line.indexOf(enumMagic[0]);
                    pushDiag(diagnostics, i, pos, enumMagic[0].length, DiagnosticSeverity.Error,
                        'enum 不支持构造/析构函数（11.枚举）。');
                }
            }
        }

        // struct 禁止 extends（17.结构体）
        if (/^\s*struct\s+[A-Za-z_]\w*\s+extends\b/.test(code)) {
            let pos = line.search(/\bextends\b/);
            pushDiag(diagnostics, i, pos, 7, DiagnosticSeverity.Error,
                'struct 不允许 extends；可用字段嵌套代替（17.结构体）。');
        }

        // 无类型又无值的变量无法确定类型（03.变量）
        let bareVar = code.match(/^\s*(?:var\s+)?(\$[A-Za-z_]\w*)\s*;\s*$/);
        if (bareVar) {
            let pos = line.indexOf(bareVar[1]);
            pushDiag(diagnostics, i, pos, bareVar[1].length, DiagnosticSeverity.Error,
                '变量必须有类型或初值，否则无法在编译期确定类型（03.变量）。');
        }

        // 调用处不写 & 的诊断已删除：18.与C互操作引入表达式位取地址 &$x（指针实参、$p = &$x 均合法），
        // 与声明位引用参数按位置消歧，LSP 无法可靠区分，交给编译器检查。

        // 引用参数不能带默认值（16.运算符 §引用不能做的事；声明位规则不变）
        let refDefault = code.match(/&\s*\$[A-Za-z_]\w*\s*=(?!=)/);
        if (refDefault) {
            let pos = line.indexOf(refDefault[0]);
            pushDiag(diagnostics, i, pos, refDefault[0].length, DiagnosticSeverity.Error,
                '引用参数不能带默认值（16.运算符 §引用不能做的事）。');
        }

        // for 循环变量不能取引用（16.运算符 §引用不能做的事）
        let asRef = code.match(/\bas\s*&/);
        if (asRef) {
            let pos = line.indexOf(asRef[0]);
            pushDiag(diagnostics, i, pos, asRef[0].length, DiagnosticSeverity.Error,
                'for 循环变量不能取引用：for ($arr as &$v) 非法（16.运算符 §引用不能做的事）。');
        }

        // or 兜底块之后不能再接成员访问（15.错误处理 §形式三）
        let orChain = code.match(/\bor\s*\{[^{}]*\}\s*(?:->|::)/);
        if (orChain) {
            let pos = line.indexOf(orChain[0]);
            pushDiag(diagnostics, i, pos, orChain[0].length, DiagnosticSeverity.Error,
                'or { } 之后不能再接 -> / ::，需先赋值再访问（15.错误处理）。');
        }

        // null 只能赋给可空类型（14.可空类型）
        let nullToNonNullable = code.match(/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/);
        if (nullToNonNullable) {
            let pos = line.indexOf(nullToNonNullable[0]);
            pushDiag(diagnostics, i, pos, nullToNonNullable[0].length, DiagnosticSeverity.Error,
                'null 不能赋给非空类型，请写 ?T 或去掉赋值（14.可空类型）。');
        }
        // $a = null 无法推导基础类型（14.可空类型 §声明与默认值）
        if (/^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/.test(code)) {
            let pos = line.indexOf('$');
            pushDiag(diagnostics, i, pos, 1, DiagnosticSeverity.Error,
                '$a = null 无法推导基础类型，请显式写 $a:?T = null;（14.可空类型）。');
        }

        // enum 不参与继承（11.枚举）
        if (/^\s*enum\s+[A-Za-z_]\w*[^{]*\b(?:extends|implements)\b/.test(code)) {
            let pos = line.search(/\b(?:extends|implements)\b/);
            pushDiag(diagnostics, i, pos, 9, DiagnosticSeverity.Error,
                'enum 不支持继承，也不能 implements 接口（11.枚举）。');
        }

        // 裸 $this 插值编译报错（06.字符串；编译器：$this cannot be interpolated bare; use {$this->prop}）
        for (let m of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
            let bareThis = m[1].match(/(?<![\\{])\$this\b/);
            if (bareThis) {
                let pos = line.indexOf('$this', m.index!);
                pushDiag(diagnostics, i, pos, 5, DiagnosticSeverity.Error,
                    '裸 $this 不能插值（会得到 "hello ->name"），请写 {$this->prop}（06.字符串）。');
            }
        }

        // 18.与C互操作 §4：# 指令只开放 6 个（顶层限制与 #if 块内嵌套交给编译器精确检查）
        let hashDir = code.match(/^\s*#\s*([A-Za-z_]\w*)/);
        if (hashDir) {
            const allowed = ['include', 'flag', 'pkgconfig', 'if', 'elseif', 'else'];
            if (!allowed.includes(hashDir[1])) {
                let pos = line.indexOf('#');
                pushDiag(diagnostics, i, pos, 1, DiagnosticSeverity.Error,
                    `未知的预处理指令 #${hashDir[1]}；只开放 #include / #flag / #if / #elseif / #else / #pkgconfig（18.与C互操作 §4）。`);
            }
        }

        // 18.与C互操作：C_ 是保留前缀（声明名不得以 C_ 开头；extern 函数除外）
        if (!/^\s*extern\b/.test(code)) {
            let cDecl = code.match(/\b(?:function|class|struct|interface|enum)\s+(C_[A-Za-z0-9_]*)/);
            let cNs = !cDecl ? code.match(/^\s*namespace\s+(C_[A-Za-z0-9_]*)/) : null;
            let cName = cDecl ? cDecl[1] : (cNs ? cNs[1] : null);
            if (cName) {
                let pos = line.indexOf(cName);
                pushDiag(diagnostics, i, pos, cName.length, DiagnosticSeverity.Error,
                    'C_ 是互操作保留前缀：声明名（函数/类/struct/接口/枚举/命名空间）不得以 C_ 开头（18.与C互操作）。');
            }
        }

        // extern 签名类型白名单（18.与C互操作 §1）：禁 string/数组/!T/引用参数/默认参数/fn 类型
        let externSig = code.match(/^\s*extern\s+fn\s+[A-Za-z_]\w*\s*\(([^)]*)\)\s*:\s*([^;]+);/);
        if (externSig) {
            const sigBody = externSig[1] + '):' + externSig[2];
            let bad = '';
            if (/\bstring\b/.test(sigBody)) bad = 'string（经 voidptr + cStr/strFromC 桥接）';
            else if (/\[\]/.test(sigBody)) bad = '数组类型';
            else if (/![A-Za-z_(]/.test(sigBody)) bad = '!T';
            else if (/\bfn\b/.test(sigBody)) bad = 'fn 类型（C 回调用 cfun）';
            else if (/[\w\]]\s*&\s*\$/.test(sigBody)) bad = '引用参数（指针用 &T）';
            else if (/=\s*[^=]/.test(sigBody)) bad = '默认参数';
            if (bad) {
                let pos = line.indexOf('extern');
                pushDiag(diagnostics, i, pos, 6, DiagnosticSeverity.Error,
                    `extern 签名禁止 ${bad}；签名类型限 C 能理解的白名单（18.与C互操作 §1）。`);
            }
        }

        // 14.可空类型 §weak<T> 弱引用规则
        let weakNullable = code.match(/\?\s*weak\s*</);
        if (weakNullable) {
            let pos = line.indexOf(weakNullable[0]);
            pushDiag(diagnostics, i, pos, weakNullable[0].length, DiagnosticSeverity.Error,
                '?weak<T> 非法：弱观察者本身就是"死即 null"语义，不可再可空化（14.可空类型 §weak）。');
        }
        let weakArray = code.match(/weak\s*<[^>]*>\s*\[\]/);
        if (weakArray) {
            let pos = line.indexOf(weakArray[0]);
            pushDiag(diagnostics, i, pos, weakArray[0].length, DiagnosticSeverity.Error,
                'weak<T>[] 非法：弱观察者只能存于局部变量或类字段，不能作数组元素（14.可空类型 §weak）。');
        }
        let weakPrim = code.match(/weak\s*<\s*(?:int|string|bool|f64|f32|i8|i16|i32|i64|u8|u16|u32|u64|float|voidptr|cfun)\s*>/);
        if (weakPrim) {
            let pos = line.indexOf(weakPrim[0]);
            pushDiag(diagnostics, i, pos, weakPrim[0].length, DiagnosticSeverity.Error,
                'weak<T> 的 T 只能是具体类，不支持内置类型与 struct/接口/数组（14.可空类型 §weak）。');
        }

        // 05.基本类型 §数字分隔符：_ 必须夹在两个数字之间（1_ 结尾 / 1__0 连续为编译错）
        let badSep = code.match(/\d(?:__+|_(?!\d))/);
        if (badSep) {
            let pos = line.indexOf(badSep[0]);
            pushDiag(diagnostics, i, pos, badSep[0].length, DiagnosticSeverity.Error,
                '数字分隔符 _ 必须夹在两个数字之间：1_（结尾）与 1__0（连续）是编译错误；_1 是标识符（05.基本类型）。');
        }

        // 命名空间只用分号形式（10.命名空间）
        if (/^\s*namespace\s+[\w\\]+\s*\{/.test(code)) {
            let pos = line.indexOf('namespace');
            pushDiag(diagnostics, i, pos, 9, DiagnosticSeverity.Error,
                '命名空间写作 namespace A;，不支持块形式（10.命名空间）。');
        }

        for (let ch of code) {
            if (ch === '{') {
                let decl = line.match(/^\s*(class|struct|interface|enum)\s+/);
                if (decl && classBraceLevel < 0) {
                    classBraceLevel = braceDepth;
                    classKind = decl[1];
                }
                braceDepth++;
            } else if (ch === '}') {
                braceDepth--;
                if (classBraceLevel >= 0 && braceDepth === classBraceLevel) {
                    classBraceLevel = -1;
                    classKind = '';
                }
            }
        }
    }

    // 花括号平衡：先剥离注释与字符串，避免字符串/跨行注释中的 {} 误报
    const braceCommentState = { inBlockComment: false };
    let codeOnly = lines.map(line => stripCommentsAndStrings(line, braceCommentState)).join('\n');
    let totalOpen = (codeOnly.match(/\{/g) || []).length;
    let totalClose = (codeOnly.match(/\}/g) || []).length;
    if (totalOpen !== totalClose) {
        diagnostics.push({
            severity: DiagnosticSeverity.Warning,
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            message: `花括号不平衡：${totalOpen} 个 {，${totalClose} 个 }。`,
            source: 'tinyphp'
        });
    }

    checkUnusedSymbols(lines, diagnostics);
    connection.sendDiagnostics({ uri: textDocument.uri, diagnostics });
}

function pushDiag(diagnostics: Diagnostic[], line: number, character: number, length: number,
                  severity: DiagnosticSeverity, message: string): void {
    if (character < 0) return;
    diagnostics.push({
        severity,
        range: { start: { line, character }, end: { line, character: character + Math.max(length, 1) } },
        message,
        source: 'tinyphp'
    });
}

// 未使用变量/常量检测（信息级提示，不影响编译）
function checkUnusedSymbols(lines: string[], diagnostics: Diagnostic[]) {
    let varDefs: { name: string; line: number; col: number }[] = [];
    let constDefs: { name: string; line: number; col: number }[] = [];
    let classBraceLevel = -1;
    let braceDepth = 0;
    const scanCommentState = { inBlockComment: false };

    for (let i = 0; i < lines.length; i++) {
        let code = stripCommentsAndStrings(lines[i], scanCommentState);
        if (/^\s*(class|struct|interface|enum)\s+/.test(code) && classBraceLevel < 0) classBraceLevel = braceDepth;

        // 局部变量：只收集函数体内的赋值；类成员由 public/private/protected 起始，不算局部变量
        let varAssign = code.match(/^\s*(\$[A-Za-z_]\w*)\s*=/);
        if (varAssign && !/^\s*(public|private|protected|static|const)\b/.test(code)) {
            varDefs.push({ name: varAssign[1], line: i, col: code.indexOf(varAssign[1]) });
        }
        let constMatch = code.match(/^\s*const\s+([A-Z]\w*)\s*(?::[^=;]+)?=/);
        if (constMatch && classBraceLevel < 0) {
            constDefs.push({ name: constMatch[1], line: i, col: code.indexOf(constMatch[1]) });
        }

        for (let ch of code) {
            if (ch === '{') {
                if (/^\s*(class|struct|interface|enum)\s+/.test(code) && classBraceLevel < 0) classBraceLevel = braceDepth;
                braceDepth++;
            } else if (ch === '}') {
                braceDepth--;
                if (classBraceLevel >= 0 && braceDepth === classBraceLevel) classBraceLevel = -1;
            }
        }
    }

    let used = new Set<string>();
    for (let line of lines) {
        let code = stripCommentsAndStrings(line);
        for (let m of code.matchAll(/\$([A-Za-z_]\w*)/g)) {
            let name = '$' + m[1];
            let after = code.substring(m.index! + m[0].length, m.index! + m[0].length + 2);
            let isDefinition = after.startsWith('=') && !after.startsWith('==') && !after.startsWith('=>') &&
                !['+=', '-=', '*=', '/=', '%='].includes(after);
            if (!isDefinition) used.add(name);
        }
    }

    for (let def of varDefs) {
        if (!used.has(def.name)) {
            diagnostics.push({
                severity: DiagnosticSeverity.Information,
                range: { start: { line: def.line, character: def.col }, end: { line: def.line, character: def.col + def.name.length } },
                message: `变量 ${def.name} 已声明但未使用。`,
                source: 'tinyphp',
                tags: [DiagnosticTag.Unnecessary]
            });
        }
    }
    for (let def of constDefs) {
        if (!lines.some((line, idx) => idx !== def.line &&
            new RegExp(`\\b${def.name}\\b`).test(stripCommentsAndStrings(line)))) {
            diagnostics.push({
                severity: DiagnosticSeverity.Information,
                range: { start: { line: def.line, character: def.col }, end: { line: def.line, character: def.col + def.name.length } },
                message: `常量 ${def.name} 已声明但未使用。`,
                source: 'tinyphp',
                tags: [DiagnosticTag.Unnecessary]
            });
        }
    }
}


// 规范没有异常/try-catch；失败由 ?T / !T 与 or { } 表达。
// 保留接口与调用点，始终返回空集合，避免规范外的 ! 提示。
interface ExceptionCallSite {
    line: number;
    afterCallChar: number;
    message: string;
}

function collectExceptionCallSites(_text: string, _lines: string[]): ExceptionCallSite[] {
    return [];
}

// 剥离注释和字符串（用于符号使用扫描）
function stripCommentsAndStrings(line: string, state?: { inBlockComment: boolean }): string {
    let result = '';
    let i = 0;
    let inString: '"' | "'" | null = null;
    let escape = false;
    while (i < line.length) {
        let ch = line[i];
        let next = line[i + 1] || '';
        if (inString) {
            if (escape) { escape = false; i++; continue; }
            if (ch === '\\') { escape = true; i++; continue; }
            if (ch === inString) { inString = null; i++; continue; }
            i++;
            continue;
        }
        // 跨行块注释：整行后续内容都不可见（含 /** ... */ docblock 内的 ** 等）
        if (state && state.inBlockComment) {
            let end = line.indexOf('*/', i);
            if (end === -1) return result;
            state.inBlockComment = false;
            i = end + 2;
            continue;
        }
        if (ch === '/' && next === '/') break;
        if (ch === '/' && next === '*') {
            let end = line.indexOf('*/', i + 2);
            if (end === -1) {
                if (state) { state.inBlockComment = true; return result; }
                break;
            }
            i = end + 2;
            continue;
        }
        if (ch === '"' || ch === "'") { inString = ch; i++; continue; }
        result += ch;
        i++;
    }
    return result;
}


// ---- Completion ----

connection.onCompletion(
    (textDocumentPosition: TextDocumentPositionParams): CompletionItem[] => {
        let document = documents.get(textDocumentPosition.textDocument.uri);
        if (!document) return TinyPHP.getCompletionItems();
        let text = document.getText();
        let offset = document.offsetAt(textDocumentPosition.position);
        let wordStart = offset;
        while (wordStart > 0 && /[\w$]/.test(text[wordStart - 1])) {
            wordStart--;
        }
        let prefix = text.substring(wordStart, offset);
        return TinyPHP.getCompletionItems(prefix);
    }
);

connection.onCompletionResolve(
    (item: CompletionItem): CompletionItem => {
        if (item.data === 'function') {
            let doc = TinyPHP.getFunctionDocumentation(item.label);
            if (doc) {
                item.documentation = { kind: MarkupKind.Markdown, value: doc };
            }
        } else if (item.data === 'keyword') {
            let doc = TinyPHP.getKeywordDocumentation(item.label);
            if (doc) {
                item.documentation = { kind: MarkupKind.Markdown, value: doc };
            }
        } else if (item.data === 'c-interop') {
            let doc = TinyPHP.getCInteropDocumentation(item.label);
            if (doc) {
                item.documentation = { kind: MarkupKind.Markdown, value: doc };
            }
        } else if (item.data === 'preprocessor') {
            let doc = TinyPHP.getPreprocessorDocumentation(item.label);
            if (doc) {
                item.documentation = { kind: MarkupKind.Markdown, value: doc };
            }
        } else if (item.data === 'type') {
            let doc = TinyPHP.getTypeDocumentation(item.label);
            if (doc) {
                item.documentation = { kind: MarkupKind.Markdown, value: doc };
            }
        } else if (item.data === 'c-type') {
            let doc = TinyPHP.getCTypeDocumentation(item.label);
            if (doc) {
                item.documentation = { kind: MarkupKind.Markdown, value: doc };
            }
        } else if (item.data === 'constant') {
            let doc = TinyPHP.getConstantDocumentation(item.label);
            if (doc) {
                item.documentation = { kind: MarkupKind.Markdown, value: doc };
            }
        } else if (item.data === 'class-method') {
            // item.label 格式 "ClassName::method" 或 "ClassName->method"
            const m = item.label.match(/^(.+?)(?:::|->)(.+)$/);
            if (m) {
                let doc = TinyPHP.getClassMethodDocumentation(m[1], m[2]);
                if (doc) {
                    item.documentation = { kind: MarkupKind.Markdown, value: doc };
                }
            }
        }
        return item;
    }
);

// ---- Hover ----

connection.onHover(
    (_textDocumentPosition: TextDocumentPositionParams): Hover | null => {
        let document = documents.get(_textDocumentPosition.textDocument.uri);
        if (!document) {
            return null;
        }

        let word = getWordAtPosition(
            document,
            _textDocumentPosition.position
        );

        if (!word) {
            return null;
        }

        // Check if it's a built-in function
        let funcDoc = TinyPHP.getFunctionDocumentation(word);
        if (funcDoc) {
            return {
                contents: {
                    kind: MarkupKind.Markdown,
                    value: funcDoc
                }
            };
        }

        // Check if it's a keyword
        let keywordDoc = TinyPHP.getKeywordDocumentation(word);
        if (keywordDoc) {
            return {
                contents: {
                    kind: MarkupKind.Markdown,
                    value: keywordDoc
                }
            };
        }

        // Check if it's a built-in type
        let typeDoc = TinyPHP.getTypeDocumentation(word);
        if (typeDoc) {
            return {
                contents: {
                    kind: MarkupKind.Markdown,
                    value: typeDoc
                }
            };
        }

        // Check if it's a C type annotation (C.int, C.double, ...)
        let cTypeDoc = TinyPHP.getCTypeDocumentation(word);
        if (cTypeDoc) {
            return {
                contents: {
                    kind: MarkupKind.Markdown,
                    value: cTypeDoc
                }
            };
        }

        // Check if it's a C interop function (phpc_*, c_int, etc.)
        let cInteropDoc = TinyPHP.getCInteropDocumentation(word);
        if (cInteropDoc) {
            return {
                contents: {
                    kind: MarkupKind.Markdown,
                    value: cInteropDoc
                }
            };
        }

        // Check if it's an extension constant (FILTER_*, PREG_*, ZLIB_*, etc.)
        let constDoc = TinyPHP.getConstantDocumentation(word);
        if (constDoc) {
            return {
                contents: {
                    kind: MarkupKind.Markdown,
                    value: constDoc
                }
            };
        }

        // 工作目录 .tp 文件里的函数/类 docblock（内置词表查不到时兜底）
        let customDoc = CustomDocs.getCustomDoc(word);
        if (!customDoc && word.includes('\\')) {
            // 带命名空间前缀（Os\eachChunk）时回退查短名
            customDoc = CustomDocs.getCustomDoc(word.split('\\').pop()!);
        }
        if (customDoc) {
            return {
                contents: {
                    kind: MarkupKind.Markdown,
                    value: customDoc.markdown
                }
            };
        }

        return null;
    }
);

// ---- Signature Help ----

connection.onSignatureHelp(
    (_textDocumentPosition: TextDocumentPositionParams): SignatureHelp | null => {
        let document = documents.get(_textDocumentPosition.textDocument.uri);
        if (!document) {
            return null;
        }

        let text = document.getText();
        let offset = document.offsetAt(_textDocumentPosition.position);

        // Find the function being called
        let funcName = getCurrentFunction(text, offset);
        if (!funcName) {
            return null;
        }

        let sig = TinyPHP.getFunctionSignature(funcName);
        if (!sig) {
            return null;
        }

        // Count commas to determine active parameter
        let paramStart = text.lastIndexOf('(', offset);
        let argsText = text.substring(paramStart + 1, offset);
        let activeParam = (argsText.match(/,/g) || []).length;

        return {
            signatures: [sig],
            activeSignature: 0,
            activeParameter: Math.min(activeParam, sig.parameters?.length ? sig.parameters.length - 1 : 0)
        };
    }
);

// ---- Document Symbols ----

connection.onDocumentSymbol(
    (_params: DocumentSymbolParams): SymbolInformation[] => {
        let document = documents.get(_params.textDocument.uri);
        if (!document) {
            return [];
        }

        let symbols: SymbolInformation[] = [];
        let text = document.getText();
        let lines = text.split(/\r?\n/);
        let uri = _params.textDocument.uri;

        for (let i = 0; i < lines.length; i++) {
            let line = lines[i].trim();

            // Class declaration
            let classMatch = line.match(
                /^\s*(class|struct|interface|enum)\s+([a-zA-Z_]\w*)/
            );
            if (classMatch) {
                symbols.push({
                    name: classMatch[2],
                    kind: SymbolKind.Class,
                    location: {
                        uri: uri,
                        range: {
                            start: { line: i, character: line.indexOf(classMatch[2]) },
                            end: { line: i, character: line.indexOf(classMatch[2]) + classMatch[2].length }
                        }
                    },
                    containerName: ''
                });
                continue;
            }

            // Function/method declaration
            let funcMatch = line.match(
                /^\s*(public|private|protected|static\s+)*\s*function\s+([a-zA-Z_]\w*)\s*\(/
            );
            if (funcMatch) {
                symbols.push({
                    name: funcMatch[2],
                    kind: SymbolKind.Function,
                    location: {
                        uri: uri,
                        range: {
                            start: { line: i, character: line.indexOf(funcMatch[2]) },
                            end: { line: i, character: line.indexOf(funcMatch[2]) + funcMatch[2].length }
                        }
                    },
                    containerName: ''
                });
                continue;
            }

            // Namespace
            let nsMatch = line.match(/^\s*namespace\s+([a-zA-Z_\\][\w\\]+)/);
            if (nsMatch) {
                symbols.push({
                    name: nsMatch[1],
                    kind: SymbolKind.Namespace,
                    location: {
                        uri: uri,
                        range: {
                            start: { line: i, character: line.indexOf(nsMatch[1]) },
                            end: { line: i, character: line.indexOf(nsMatch[1]) + nsMatch[1].length }
                        }
                    },
                    containerName: ''
                });
            }
        }

        return symbols;
    }
);

// ---- Go to Definition ----

connection.onDefinition(
    (_textDocumentPosition: TextDocumentPositionParams): Definition | null => {
        let document = documents.get(_textDocumentPosition.textDocument.uri);
        if (!document) {
            return null;
        }

        let word = getWordAtPosition(document, _textDocumentPosition.position);
        if (!word) {
            return null;
        }

        let text = document.getText();
        let lines = text.split(/\r?\n/);

        // Search for function definitions
        let funcPattern = new RegExp(
            `function\\s+${escapeRegExp(word)}\\s*\\(`
        );
        for (let i = 0; i < lines.length; i++) {
            if (funcPattern.test(lines[i])) {
                let col = lines[i].search(funcPattern) + 'function '.length;
                return {
                    uri: _textDocumentPosition.textDocument.uri,
                    range: {
                        start: { line: i, character: col },
                        end: { line: i, character: col + word.length }
                    }
                };
            }
        }

        // Search for class definitions
        let classPattern = new RegExp(
            `\\b(class|struct|interface|enum)\\s+${escapeRegExp(word)}\\b`
        );
        for (let i = 0; i < lines.length; i++) {
            let match = lines[i].match(classPattern);
            if (match) {
                let col = lines[i].indexOf(word);
                return {
                    uri: _textDocumentPosition.textDocument.uri,
                    range: {
                        start: { line: i, character: col },
                        end: { line: i, character: col + word.length }
                    }
                };
            }
        }

        // Search for variable assignments
        if (word.startsWith('$')) {
            let varPattern = new RegExp(
                `\\${escapeRegExp(word)}\\s*(=|=>)`
            );
            for (let i = 0; i < lines.length; i++) {
                if (varPattern.test(lines[i])) {
                    let col = lines[i].indexOf(word);
                    return {
                        uri: _textDocumentPosition.textDocument.uri,
                        range: {
                            start: { line: i, character: col },
                            end: { line: i, character: col + word.length }
                        }
                    };
                }
            }
        }

        return null;
    }
);

// ---- Inlay Hints (灰色推导类型提示) ----

connection.languages.inlayHint.on(
    (params: InlayHintParams): InlayHint[] | null => {
        let document = documents.get(params.textDocument.uri);
        if (!document) return null;

        let settings = globalSettings;
        if (!settings.inlayHints.enable) return null;

        let text = document.getText();
        let lines = text.split(/\r?\n/);
        let hints: InlayHint[] = [];

        // 类块追踪（与诊断中的逻辑一致）
        let braceDepth = 0;
        let classBraceLevel = -1;

        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            let trimmed = line.trim();

            // 跳过空行/注释/预处理器
            if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) {
                updateBraceState(line);
                continue;
            }

            // 1. 函数参数无类型 → 在 $param 前显示灰色类型提示
            if (settings.inlayHints.showParameterTypes) {
                let funcSig = line.match(/\bfunction\s+\w*\s*\(([^)]*)\)/);
                if (funcSig) {
                    let paramsStr = funcSig[1];
                    // 解析每个参数
                    let params = parseParams(paramsStr);
                    for (let p of params) {
                        if (!p.type && p.name.startsWith('$')) {
                            // 参数类型在 TinyPHP 中必填；有默认值时只显示推导结果，不引入 mixed
                            let pIdx = line.indexOf(p.name, line.indexOf('('));
                            let inferred = inferTypeFromDefault(p.default);
                            if (pIdx !== -1 && inferred) {
                                hints.push({
                                    position: Position.create(i, pIdx + p.name.length),
                                    label: `:${inferred}`,
                                    kind: InlayHintKind.Type,
                                    paddingLeft: false,
                                    paddingRight: false,
                                    tooltip: `参数 ${p.name} 缺少类型。根据默认值推导为 ${inferred}；请显式写出类型。`
                                });
                            }
                        }
                    }
                }
            }

            // 2. 全局/命名空间/函数内常量无类型 → 在常量名前显示推导类型
            //    （类常量也有 Warning 诊断，但 Inlay Hint 提供额外推导提示）
            if (settings.inlayHints.showConstantTypes) {
                let inClass = classBraceLevel >= 0;
                let constMatch = inClass
                    ? line.match(/^\s*(?:public|protected|private)\s+([A-Z]\w*)\s*=\s*([^;]+);/)
                    : line.match(/^\s*(?:const\s+)?([A-Z]\w*)\s*=\s*([^;]+);/);
                if (constMatch) {
                    let beforeEq = line.substring(0, line.indexOf('='));
                    let hasType = beforeEq.includes(':') ||
                        (inClass && /^\s*(?:public|protected|private)\s+[A-Za-z_]\w*\s+[A-Z]\w*$/.test(beforeEq.trim()));
                    if (!hasType) {
                        let value = constMatch[2].trim();
                        let inferred = inferTypeFromLiteral(value);
                        if (inferred) {
                            let nameIdx = line.indexOf(constMatch[1]);
                            if (nameIdx !== -1) {
                                let tooltip = inClass
                                    ? `类常量写作 [可见性] [type] [const] NAME。根据字面量推导为 ${inferred}。`
                                    : `普通常量写作 [const] NAME[:Type]。根据字面量推导为 ${inferred}。`;
                                hints.push({
                                    position: Position.create(i, nameIdx + constMatch[1].length),
                                    label: `:${inferred}`,
                                    kind: InlayHintKind.Type,
                                    paddingLeft: false,
                                    paddingRight: false,
                                    tooltip: tooltip
                                });
                            }
                        }
                    }
                }
            }

            // 3. 普通局部变量无类型标记 → $x = expr; → 显示推导类型
            //    TinyPHP 中 $x = 42 是赋值，类型按值推导。Inlay Hint 提示推导类型
            //    排除类块顶层（避免误报类属性声明 public $x;）
            //    支持跨多行表达式（如 match、数组、三元等）
            //    支持 for ($i = 0; $i < 5; $i++) 中的初始化语句类型推导
            if (settings.inlayHints.showParameterTypes) {
                let singleLineMatch = line.match(/^\s*(\$[a-zA-Z_]\w*)\s*=\s*([^;]+);/);
                let multiLineStart = /^\s*(\$[a-zA-Z_]\w*)\s*=\s*(?!.*;\s*$)/.test(line) &&
                    /\b(match|fn|function)\b/.test(line);
                // for 循环初始化：for ($i = 0; ...) — 在括号内，以 ; 分隔（非行尾 ;）
                let forInitMatch = line.match(/\bfor\s*\(\s*(\$[a-zA-Z_]\w*)\s*=\s*([^;)]+);/);

                if (singleLineMatch) {
                    // 单行赋值
                    if (!/\b(public|private|protected|static)\s+\$/.test(line)) {
                        let value = singleLineMatch[2].trim();
                        let inferred = inferTypeFromLiteral(value);
                        if (inferred) {
                            let nameIdx = line.indexOf(singleLineMatch[1]);
                            if (nameIdx !== -1) {
                                hints.push({
                                    position: Position.create(i, nameIdx + singleLineMatch[1].length),
                                    label: `:${inferred}`,
                                    kind: InlayHintKind.Type,
                                    paddingLeft: false,
                                    paddingRight: false,
                                    tooltip: `局部变量。根据表达式推导为 ${inferred}。可写为 \`${singleLineMatch[1]}:${inferred} = ${value};\` 以声明固定类型。`
                                });
                            }
                        }
                    }
                } else if (forInitMatch) {
                    // for 循环初始化语句：for ($i = 0; ...)
                    let varName = forInitMatch[1];
                    let value = forInitMatch[2].trim();
                    let inferred = inferTypeFromLiteral(value);
                    if (inferred) {
                        let nameIdx = line.indexOf(varName);
                        if (nameIdx !== -1) {
                            hints.push({
                                position: Position.create(i, nameIdx + varName.length),
                                label: `:${inferred}`,
                                kind: InlayHintKind.Type,
                                paddingLeft: false,
                                paddingRight: false,
                                tooltip: `循环变量。根据初始化表达式推导为 ${inferred}。`
                            });
                        }
                    }
                } else if (multiLineStart) {
                    // 跨多行表达式（match/fn/function 等）
                    let varMatch = line.match(/^\s*(\$[a-zA-Z_]\w*)\s*=/);
                    if (!varMatch) { updateBraceState(line); continue; }
                    let varName = varMatch[1];
                    if (/\b(public|private|protected|static)\s+\$/.test(line)) {
                        updateBraceState(line); continue;
                    }
                    // 向前扫描后续行，直到找到语句结束（行尾有 ;）
                    let exprLines = [line.trim()];
                    let endLine = i;
                    for (let j = i + 1; j < lines.length && j <= i + 50; j++) {
                        exprLines.push(lines[j].trim());
                        endLine = j;
                        if (/;\s*$/.test(lines[j])) break;
                    }
                    let fullExpr = exprLines.join(' ');
                    // 提取 $var = ...; 中的表达式部分
                    let exprMatch = fullExpr.match(/^\s*\$[a-zA-Z_]\w*\s*=\s*(.+);\s*$/);
                    if (exprMatch) {
                        let value = exprMatch[1].trim();
                        let inferred = inferTypeFromLiteral(value);
                        if (inferred) {
                            let nameIdx = line.indexOf(varName);
                            if (nameIdx !== -1) {
                                hints.push({
                                    position: Position.create(i, nameIdx + varName.length),
                                    label: `:${inferred}`,
                                    kind: InlayHintKind.Type,
                                    paddingLeft: false,
                                    paddingRight: false,
                                    tooltip: `局部变量。根据表达式推导为 ${inferred}。可写为 \`${varName}:${inferred} = ...;\` 以声明固定类型。`
                                });
                            }
                        }
                    }
                    // 更新所有跨过行的大括号状态
                    for (let j = i; j <= endLine; j++) {
                        updateBraceState(lines[j]);
                    }
                    i = endLine;
                    continue;
                }
            }

            updateBraceState(line);
        }

        // 5. 异常调用点提示：在未捕获的 |Exception 调用后显示灰色 ! 标记
        //    （try 块内 / or {} / 已加 ! 断言的调用不显示）
        let exceptionSites = collectExceptionCallSites(text, lines);
        for (let s of exceptionSites) {
            hints.push({
                position: Position.create(s.line, s.afterCallChar),
                label: '!',
                kind: InlayHintKind.Type,
                paddingLeft: false,
                paddingRight: false,
                tooltip: s.message
            });
        }

        return hints;

        // 局部函数：更新类块追踪状态
        function updateBraceState(line: string) {
            let codeOnly = line
                .replace(/\/\/.*$/, '')
                .replace(/#(?![\w\[]).*$/, '')
                .replace(/"(?:[^"\\]|\\.)*"/g, '""')
                .replace(/'(?:[^'\\]|\\.)*'/g, "''");
            let isClassDecl = /^\s*(class|struct|interface|enum)\s+/.test(line);
            for (let ch of codeOnly) {
                if (ch === '{') {
                    if (isClassDecl && classBraceLevel < 0) {
                        classBraceLevel = braceDepth;
                    }
                    braceDepth++;
                } else if (ch === '}') {
                    braceDepth--;
                    if (classBraceLevel >= 0 && braceDepth === classBraceLevel) {
                        classBraceLevel = -1;
                    }
                }
            }
        }
    }
);

// 解析函数参数字符串，返回 {name, type?, default?} 数组
function parseParams(paramsStr: string): { name: string; type?: string; default?: string }[] {
    let result: { name: string; type?: string; default?: string }[] = [];
    if (!paramsStr.trim()) return result;

    // 简单分割（不处理嵌套默认值中的逗号，可接受）
    let parts = splitParams(paramsStr);
    for (let part of parts) {
        let trimmed = part.trim();
        if (!trimmed) continue;

        // 跳过尾部逗号
        if (trimmed === ',') continue;

        // 默认值
        let defaultVal: string | undefined;
        let eqIdx = trimmed.indexOf('=');
        if (eqIdx !== -1) {
            defaultVal = trimmed.substring(eqIdx + 1).trim();
            trimmed = trimmed.substring(0, eqIdx).trim();
        }

        // 可变参数 ...
        if (trimmed.startsWith('...')) {
            trimmed = trimmed.substring(3).trim();
        }

        // 引用 &
        if (trimmed.startsWith('&')) {
            trimmed = trimmed.substring(1).trim();
        }

        // 属性提升 public/private/protected
        let visibilityMatch = trimmed.match(/^(public|private|protected)\s+(.+)$/);
        if (visibilityMatch) {
            trimmed = visibilityMatch[2].trim();
        }

        // 现在 trimmed 形如 "int $x" 或 "$x"
        let tokens = trimmed.split(/\s+/);
        if (tokens.length >= 2) {
            // 有类型
            result.push({ name: tokens[tokens.length - 1], type: tokens.slice(0, -1).join(' ') });
        } else if (tokens.length === 1) {
            // 无类型
            result.push({ name: tokens[0], default: defaultVal });
        }
    }
    return result;
}

// 按顶层逗号分割参数（处理嵌套括号/字符串）
function splitParams(s: string): string[] {
    let result: string[] = [];
    let depth = 0;
    let inString: '"' | "'" | null = null;
    let escape = false;
    let current = '';
    for (let i = 0; i < s.length; i++) {
        let ch = s[i];
        if (escape) { escape = false; current += ch; continue; }
        if (ch === '\\') { escape = true; current += ch; continue; }
        if (inString) {
            current += ch;
            if (ch === inString) inString = null;
            continue;
        }
        if (ch === '"' || ch === "'") { inString = ch; current += ch; continue; }
        if (ch === '(' || ch === '[' || ch === '{') { depth++; current += ch; continue; }
        if (ch === ')' || ch === ']' || ch === '}') { depth--; current += ch; continue; }
        if (ch === ',' && depth === 0) {
            result.push(current);
            current = '';
            continue;
        }
        current += ch;
    }
    if (current.trim()) result.push(current);
    return result;
}

// 从默认值推导类型
function inferTypeFromDefault(defaultVal?: string): string | null {
    if (!defaultVal) return null;
    return inferTypeFromLiteral(defaultVal);
}

// 从字面量或表达式推导类型（用于 Inlay Hint）
// 类型词表严格来自 05.基本类型；未知表达式不显示提示，避免规范外推断。
function inferTypeFromLiteral(expr: string): string | null {
    let trimmed = expr.trim();
    if (!trimmed) return null;

    if (trimmed === 'true' || trimmed === 'false') return 'bool';
    // null 本身不能确定基础类型（03.变量 / 14.可空类型）
    if (trimmed === 'null') return null;
    if (/^[-+]?\d+$/.test(trimmed)) return 'int';
    if (/^[-+]?(?:\d+\.\d*|\.\d+|\d+[eE][-+]?\d+)$/.test(trimmed)) return 'float';
    if (/^"(?:[^"\\]|\\.)*"$/.test(trimmed) || /^'(?:[^'\\]|\\.)*'$/.test(trimmed)) return 'string';
    // 空数组元素类型未知，不推断（T[] 的具体 T 只能由上下文确定）
    if (/^\[\s*\]$/.test(trimmed)) return null;

    // 函数调用：只查内置函数表（04.函数 §内置函数）
    let funcCall = trimmed.match(/^[A-Za-z_]\w*\s*\(/);
    if (funcCall) {
        let name = trimmed.substring(0, funcCall[0].length - 1).trim();
        return TinyPHP.getFunctionReturnType(name);
    }

    let newMatch = trimmed.match(/^new\s+([A-Z][\w\\]*)\s*\(/);
    if (newMatch) return newMatch[1].split('\\').pop()!;

    return inferTypeFromExpression(trimmed);
}

// 从复合表达式推导类型（递归）
function inferTypeFromExpression(expr: string): string | null {
    let trimmed = expr.trim();
    if (!trimmed) return null;

    let simple = inferSimpleType(trimmed);
    if (simple !== undefined) return simple;

    const tokens: string[] = [];
    const protected_ = protectStringLiterals(trimmed, tokens);
    let code = unwrapOuterParens(protected_);

    let matchType = inferMatchExpressionType(code, tokens);
    if (matchType !== undefined) return matchType;

    let ternaryParts = findTopLevelTernary(code);
    if (ternaryParts) {
        let thenType = inferTypeFromExpression(restoreStringLiterals(ternaryParts[1], tokens));
        let elseType = inferTypeFromExpression(restoreStringLiterals(ternaryParts[2], tokens));
        if (thenType && elseType) {
            if (thenType === elseType) return thenType;
            if (isNumeric(thenType) && isNumeric(elseType)) return 'float';
            return null;
        }
        return thenType || elseType;
    }

    // 成员判断 in / !in（09.控制流）
    if (/\b(?:in|!in)\b/.test(code)) return 'bool';

    // 逻辑与比较（16.运算符）
    if (findTopLevelOperator(code, '||') || findTopLevelOperator(code, '&&')) return 'bool';
    for (let op of ['==', '!=', '<=', '>=', '<', '>']) {
        if (findTopLevelOperator(code, op)) return 'bool';
    }

    // 管道 |>：取最右侧调用的结果类型
    let pipeSplit = findTopLevelOperator(code, '|>');
    if (pipeSplit) return inferTypeFromExpression(restoreStringLiterals(pipeSplit[1], tokens));

    let addSplit = findTopLevelBinaryArithOp(code, ['+', '-']);
    if (addSplit) {
        let [left, right, op] = addSplit;
        if (op === '-' && left.trim() === '') {
            return inferTypeFromExpression(restoreStringLiterals(right, tokens));
        }
        let lt = inferTypeFromExpression(restoreStringLiterals(left, tokens));
        let rt = inferTypeFromExpression(restoreStringLiterals(right, tokens));
        if (lt === 'float' || rt === 'float') return 'float';
        if (lt === 'int' && rt === 'int') return 'int';
        // string + string 为连接（16.运算符 §加法）
        if (lt === 'string' && rt === 'string') return 'string';
        return null;
    }

    let mulSplit = findTopLevelBinaryArithOp(code, ['*', '/', '%']);
    if (mulSplit) {
        let lt = inferTypeFromExpression(restoreStringLiterals(mulSplit[0], tokens));
        let rt = inferTypeFromExpression(restoreStringLiterals(mulSplit[1], tokens));
        if (lt === 'float' || rt === 'float') return 'float';
        if (lt === 'int' && rt === 'int') return 'int';
        return null;
    }

    if (/^!\s*\S/.test(code)) return 'bool';

    let constType = inferConstantType(trimmed);
    if (constType) return constType;

    return null;
}

// 简单类型判定，undefined 表示需要继续做复合表达式推导
function inferSimpleType(expr: string): string | null | undefined {
    if (!expr) return null;
    let t = expr.trim();
    if (t === 'true' || t === 'false') return 'bool';
    if (t === 'null') return null;
    if (/^[-+]?\d+$/.test(t)) return 'int';
    if (/^[-+]?(?:\d+\.\d*|\.\d+|\d+[eE][-+]?\d+)$/.test(t)) return 'float';
    if (/^"(?:[^"\\]|\\.)*"$/.test(t) || /^'(?:[^'\\]|\\.)*'$/.test(t)) return 'string';
    if (/^\[\s*\]$/.test(t)) return null;

    let funcCall = t.match(/^[A-Za-z_]\w*\s*\(/);
    if (funcCall) {
        return TinyPHP.getFunctionReturnType(t.substring(0, funcCall[0].length - 1).trim());
    }

    let newMatch = t.match(/^new\s+([A-Z][\w\\]*)\s*\(/);
    if (newMatch) return newMatch[1].split('\\').pop()!;

    return undefined;
}

function isNumeric(t: string | null): boolean {
    return t === 'int' || t === 'float';
}


// 保护字符串字面量（双引号、单引号），用 \x00index\x00 占位符替换
function protectStringLiterals(code: string, tokens: string[]): string {
    return code
        .replace(/"(?:[^"\\]|\\.)*"/g, (m) => {
            tokens.push(m);
            return `\x00${tokens.length - 1}\x00`;
        })
        .replace(/'(?:[^'\\]|\\.)*'/g, (m) => {
            tokens.push(m);
            return `\x00${tokens.length - 1}\x00`;
        });
}

// 还原字符串字面量
function restoreStringLiterals(code: string, tokens: string[]): string {
    return code.replace(/\x00(\d+)\x00/g, (_, i) => tokens[parseInt(i, 10)]);
}

// 去除最外层括号 (expr) — 若整个表达式被一对括号包围
function unwrapOuterParens(code: string): string {
    let s = code.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
        // 验证括号匹配：从第一个 ( 找到匹配的 )
        let depth = 0;
        let matchEnd = -1;
        for (let i = 0; i < s.length; i++) {
            if (s[i] === '(') depth++;
            else if (s[i] === ')') {
                depth--;
                if (depth === 0) {
                    matchEnd = i;
                    break;
                }
            }
        }
        if (matchEnd === s.length - 1) {
            // 最外层括号包裹整个表达式，去除
            s = s.slice(1, -1).trim();
        } else {
            break;
        }
    }
    return s;
}

// 在顶层（非括号内、非字符串占位符内）查找操作符，从右向左扫描，返回 [left, right]
//   op 是字符串操作符（如 '||', '+', '.' 等）
function findTopLevelOperator(code: string, op: string): [string, string] | null {
    let depth = 0;
    let i = code.length;
    while (i > 0) {
        i--;
        let ch = code[i];
        // 跳过字符串占位符 \x00digits\x00
        if (ch === '\x00') {
            // 当前 i 指向占位符末尾 \x00，向左查找开头的 \x00
            while (i > 0 && code[i - 1] !== '\x00') i--;
            if (i > 0) i--; // 现在 i 指向占位符开头 \x00
            continue; // 下次循环 i-- 后跳到占位符之前的位置
        }
        if (ch === ')') { depth++; continue; }
        if (ch === '(') { depth--; continue; }
        if (depth !== 0) continue;
        // 检查 op 是否在当前位置（op 的末尾字符在 i）
        let opLen = op.length;
        let start = i - opLen + 1;
        if (start < 0) continue;
        let candidate = code.substr(start, opLen);
        if (candidate === op) {
            // 排除操作符前后是标识符/数字字符（避免误匹配 . 在浮点数中，+ 在 ++ 中等）
            if (isOperatorBoundary(code, start, opLen)) {
                let left = code.substring(0, start);
                let right = code.substring(start + opLen);
                // 操作符两侧必须都有内容（一元操作符例外，由调用方判断）
                if (left.trim() && right.trim()) {
                    return [left, right];
                }
            }
        }
    }
    return null;
}

// 检查操作符位置是否为真正的操作符边界（非浮点数的小数点、非 ++ 等）
function isOperatorBoundary(code: string, start: number, opLen: number): boolean {
    let beforeChar = start > 0 ? code[start - 1] : '';
    let afterChar = code[start + opLen] || '';
    let op = code.substr(start, opLen);

    // 对于 . 字符串连接操作符：前后不能是数字（避免浮点数 1.5）
    if (op === '.') {
        return !/\d/.test(beforeChar) && !/\d/.test(afterChar);
    }
    // 对于 +：前后不能是 +（避免 ++）和 =（避免 +=）
    if (op === '+') {
        return beforeChar !== '+' && afterChar !== '+' && afterChar !== '=';
    }
    // 对于 -：前后不能是 -（避免 --）和 =（避免 -=）
    if (op === '-') {
        return beforeChar !== '-' && afterChar !== '-' && afterChar !== '=';
    }
    // 对于 *：前不能是 *（避免 ** 幂运算中的第二个 *）后不能是 =（避免 *=）和 *（避免 ** 幂运算中的第一个 *）
    if (op === '*') {
        return beforeChar !== '*' && afterChar !== '=' && afterChar !== '*';
    }
    // 对于 /：前不能是 /（避免注释 //）后不能是 =（避免 /=）
    if (op === '/') {
        return beforeChar !== '/' && afterChar !== '=';
    }
    // 对于 %：后不能是 =（避免 %=）
    if (op === '%') {
        return afterChar !== '=';
    }
    // 对于 &：前后不能是 &（避免 &&）后不能是 =（避免 &=）
    if (op === '&') {
        return beforeChar !== '&' && afterChar !== '&' && afterChar !== '=';
    }
    // 对于 |：前后不能是 |（避免 ||）后不能是 >（避免 |>）和 =（避免 |=）
    if (op === '|') {
        return beforeChar !== '|' && afterChar !== '|' && afterChar !== '>' && afterChar !== '=';
    }
    // 对于 ^：后不能是 =（避免 ^=）
    if (op === '^') {
        return afterChar !== '=';
    }
    // 对于 <：前不能是 <（避免 <<）后不能是 =（避免 <=）和 <（避免 <<）
    if (op === '<') {
        return beforeChar !== '<' && afterChar !== '=' && afterChar !== '<';
    }
    // 对于 >：前不能是 >（避免 >>）后不能是 =（避免 >=）
    if (op === '>') {
        return beforeChar !== '>' && afterChar !== '=';
    }
    return true;
}

// 查找顶层二元算术操作符（+ - * / %），返回 [left, right, op]
//   支持一元负号：若 - 出现在表达式开头且无左侧操作数，返回 ['', right, '-']
function findTopLevelBinaryArithOp(code: string, ops: string[]): [string, string, string] | null {
    for (let op of ops) {
        let split = findTopLevelOperator(code, op);
        if (split) {
            return [split[0], split[1], op];
        }
    }
    return null;
}

// 推导 match 表达式类型：match (subject) { cond1 => r1, cond2, cond3 => r2, default => r3 }
//   返回 string | null | undefined：
//   undefined = 不是 match 表达式
//   null = 是 match 但无法确定类型
//   string = 推导出的类型
function inferMatchExpressionType(code: string, tokens: string[]): string | null | undefined {
    // 检测是否以 match 关键字开头
    let matchHead = code.match(/^match\s*\(/);
    if (!matchHead) return undefined;

    // 找到 match 后的 (subject) 的匹配 ) 位置
    let parenStart = code.indexOf('(');
    if (parenStart === -1) return undefined;
    let parenEnd = findMatchingClose(code, parenStart, '(', ')');
    if (parenEnd === -1) return undefined;

    // 找到紧随其后的 {
    let braceStart = code.indexOf('{', parenEnd);
    if (braceStart === -1) return undefined;
    let braceEnd = findMatchingClose(code, braceStart, '{', '}');
    if (braceEnd === -1) return undefined;

    // 提取花括号内的内容
    let body = code.substring(braceStart + 1, braceEnd);
    // 还原字符串字面量
    body = restoreStringLiterals(body, tokens);

    // 按顶层逗号分割为分支
    let arms = splitTopLevelCommas(body);
    if (arms.length === 0) return null;

    // 收集所有 => 右侧表达式的类型
    let armTypes: string[] = [];
    for (let arm of arms) {
        let trimmedArm = arm.trim();
        if (!trimmedArm) continue;
        // 跳过尾部逗号
        if (trimmedArm === ',') continue;

        // 找到 => 分隔符（注意可能是多条件 cond1, cond2 => r1，但此时 arm 是单个分支已分割）
        // 找最顶层 => 的位置（避免字符串内的 =>）
        let arrowPos = findTopLevelArrow(trimmedArm);
        if (arrowPos === -1) continue; // 没找到 =>，跳过

        let resultExpr = trimmedArm.substring(arrowPos + 2).trim();
        let t = inferTypeFromExpression(resultExpr);
        if (t) armTypes.push(t);
    }

    if (armTypes.length === 0) return null;

    // 合并所有分支类型
    let firstType = armTypes[0];
    let allSame = armTypes.every(t => t === firstType);
    if (allSame) return firstType;

    // 数值类型混合 → float
    if (armTypes.every(t => isNumeric(t))) return 'float';

    return null;
}

// 找到顶层 => 的位置（避免字符串字面量内的 =>）
function findTopLevelArrow(code: string): number {
    let depth = 0;
    let i = 0;
    while (i < code.length - 1) {
        let ch = code[i];
        // 跳过字符串字面量
        if (ch === '"' || ch === "'") {
            let quote = ch;
            i++;
            while (i < code.length) {
                if (code[i] === '\\') { i += 2; continue; }
                if (code[i] === quote) { i++; break; }
                i++;
            }
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') { depth++; i++; continue; }
        if (ch === ')' || ch === ']' || ch === '}') { depth--; i++; continue; }
        if (depth === 0 && ch === '=' && code[i + 1] === '>') {
            return i;
        }
        i++;
    }
    return -1;
}

// 按顶层逗号分割（跳过括号、方括号、花括号、字符串）
function splitTopLevelCommas(s: string): string[] {
    let result: string[] = [];
    let depth = 0;
    let current = '';
    let i = 0;
    while (i < s.length) {
        let ch = s[i];
        // 跳过字符串字面量
        if (ch === '"' || ch === "'") {
            let quote = ch;
            current += ch;
            i++;
            while (i < s.length) {
                if (s[i] === '\\') { current += s[i] + (s[i + 1] || ''); i += 2; continue; }
                current += s[i];
                if (s[i] === quote) { i++; break; }
                i++;
            }
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') { depth++; current += ch; i++; continue; }
        if (ch === ')' || ch === ']' || ch === '}') { depth--; current += ch; i++; continue; }
        if (ch === ',' && depth === 0) {
            result.push(current);
            current = '';
            i++;
            continue;
        }
        current += ch;
        i++;
    }
    if (current.trim()) result.push(current);
    return result;
}

// 找到匹配的闭合括号位置（从 openPos 的开括号开始）
function findMatchingClose(code: string, openPos: number, open: string, close: string): number {
    let depth = 0;
    for (let i = openPos; i < code.length; i++) {
        if (code[i] === open) depth++;
        else if (code[i] === close) {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

// 查找顶层三元表达式 expr ? then : else
//   返回 [cond, then, else] 或 null
function findTopLevelTernary(code: string): [string, string, string] | null {
    let depth = 0;
    let qPos = -1;
    let colonPos = -1;
    // 找到第一个不在括号/字符串占位符内的 ?
    for (let i = 0; i < code.length; i++) {
        let ch = code[i];
        if (ch === '\x00') {
            // 跳过占位符 \x00index\x00
            while (i < code.length && code[i] !== '\x00') i++;
            if (i < code.length) i++; // 跳过尾 \x00
            continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (depth === 0 && ch === '?' && i + 1 < code.length && code[i + 1] !== '?') {
            // 不是 ?? 空合并
            if (i === 0 || code[i - 1] !== '?') {
                qPos = i;
                break;
            }
        }
    }
    if (qPos === -1) return null;

    // 从 qPos 之后找匹配的 : （考虑嵌套三元）
    depth = 0;
    let ternaryDepth = 0;
    for (let i = qPos + 1; i < code.length; i++) {
        let ch = code[i];
        if (ch === '\x00') {
            while (i < code.length && code[i] !== '\x00') i++;
            if (i < code.length) i++;
            continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (depth === 0 && ch === '?' && i + 1 < code.length && code[i + 1] !== '?') {
            ternaryDepth++;
        } else if (depth === 0 && ch === ':') {
            if (ternaryDepth === 0) {
                colonPos = i;
                break;
            }
            ternaryDepth--;
        }
    }
    if (colonPos === -1) return null;

    let cond = code.substring(0, qPos);
    let thenExpr = code.substring(qPos + 1, colonPos);
    let elseExpr = code.substring(colonPos + 1);
    return [cond, thenExpr, elseExpr];
}

// 规范只定义预定义常量 TPHP_VERSION（07.常量），其余标识符不做类型推断
function inferConstantType(name: string): string | null {
    if (name === 'TPHP_VERSION') return 'string';
    if (name === 'true' || name === 'false') return 'bool';
    return null;
}


// ---- Formatting ----

connection.onDocumentFormatting((params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    return formatDocument(doc, {
        tabSize: params.options.tabSize,
        insertSpaces: params.options.insertSpaces
    });
});

connection.onDocumentRangeFormatting((params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    return formatRange(doc, params.range, {
        tabSize: params.options.tabSize,
        insertSpaces: params.options.insertSpaces
    });
});

// ---- Utility functions ----

function getWordAtPosition(document: TextDocument, position: Position): string | null {
    let text = document.getText();
    let offset = document.offsetAt(position);
    let wordStart = offset;
    let wordEnd = offset;

    // Find start of word
    while (wordStart > 0 && /[\w$\\]/.test(text[wordStart - 1])) {
        wordStart--;
    }

    // Find end of word
    while (wordEnd < text.length && /[\w$]/.test(text[wordEnd])) {
        wordEnd++;
    }

    if (wordStart === wordEnd) {
        return null;
    }

    return text.substring(wordStart, wordEnd);
}

function getCurrentFunction(text: string, offset: number): string | null {
    // Find the function name before the current position
    let searchStart = text.lastIndexOf('(', offset);
    if (searchStart === -1) {
        return null;
    }

    // Find where the function name starts
    let nameEnd = searchStart;
    while (nameEnd > 0 && /\s/.test(text[nameEnd - 1])) {
        nameEnd--;
    }

    let nameStart = nameEnd;
    while (nameStart > 0 && /[\w\\]/.test(text[nameStart - 1])) {
        nameStart--;
    }

    if (nameStart === nameEnd) {
        return null;
    }

    return text.substring(nameStart, nameEnd);
}

function escapeRegExp(string: string): string {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---- Configuration ----

interface TinyPHPSettings {
    diagnostics: {
        enable: boolean;
    };
    completion: {
        enable: boolean;
    };
    hover: {
        enable: boolean;
    };
    signatureHelp: {
        enable: boolean;
    };
    inlayHints: {
        enable: boolean;
        showParameterTypes: boolean;
        showConstantTypes: boolean;
    };
    files: {
        exclude: string[];
        associations: string[];
    };
    /** 编译器安装根目录（含 lib/ 标准库），用于自定义函数/类 docblock 悬停 */
    compilerPath: string;
}

const defaultSettings: TinyPHPSettings = {
    diagnostics: { enable: true },
    completion: { enable: true },
    hover: { enable: true },
    signatureHelp: { enable: true },
    inlayHints: {
        enable: true,
        showParameterTypes: true,
        showConstantTypes: true
    },
    files: {
        exclude: ['**/.git/**', '**/node_modules/**', '**/vendor/**'],
        associations: ['*.tp']
    },
    compilerPath: ''
};

let globalSettings: TinyPHPSettings = defaultSettings;

async function getDocumentSettings(resource: string): Promise<TinyPHPSettings> {
    if (!hasConfigurationCapability) {
        return globalSettings;
    }
    let result = await connection.workspace.getConfiguration({
        scopeUri: resource,
        section: 'tinyphp'
    });
    return result || globalSettings;
}

// 重建自定义符号文档索引：工作区目录 + 编译器 lib/
async function rebuildCustomDocIndex(): Promise<void> {
    CustomDocs.clearCustomDocs();
    // 当前已打开文档（内存中最新的内容优先）
    for (const doc of documents.all()) {
        if (doc.languageId === 'tinyphp' || doc.uri.endsWith('.tp')) {
            CustomDocs.indexDocument(doc.uri, doc.getText());
        }
    }
    // 工作区目录（客户端不支持 workspaceFolders 时跳过，不影响编译器 lib 索引）
    if (hasWorkspaceFolderCapability) {
        try {
            let folders = await connection.workspace.getWorkspaceFolders();
            for (const folder of (folders || [])) {
                const dir = decodeURIComponent(folder.uri.replace(/^file:\/\//, '').replace(/^\/(\w:)/, '$1'));
                CustomDocs.indexDirectory(dir);
            }
        } catch {
            // 客户端未实现 workspace/workspaceFolders 请求时忽略
        }
    }
    // 编译器目录（用户设置指向安装根，标准库在 lib/）
    let compilerPath = '';
    try {
        const cfg = await connection.workspace.getConfiguration({ section: 'tinyphp' });
        compilerPath = (cfg && cfg.compilerPath) || globalSettings.compilerPath || '';
    } catch { compilerPath = globalSettings.compilerPath || ''; }
    if (compilerPath) {
        const fs = require('fs') as typeof import('fs');
        const path = require('path') as typeof import('path');
        let libDir = path.join(compilerPath, 'lib');
        if (fs.existsSync(libDir)) CustomDocs.indexDirectory(libDir, '编译器标准库');
        else if (fs.existsSync(compilerPath)) CustomDocs.indexDirectory(compilerPath, '编译器目录');
    }
    connection.console.log(`自定义文档索引: ${CustomDocs.customDocCount()} 条`);
}

// Listen for configuration changes
connection.onDidChangeConfiguration(change => {
    if (hasConfigurationCapability) {
        // Reset all cached document settings
    } else {
        globalSettings = <TinyPHPSettings>(
            (change.settings.tinyphp || defaultSettings)
        );
    }
    rebuildCustomDocIndex().catch(() => {});
});

// ============================================================================
// Semantic tokens：现代主题（Dark+ 等）的函数名/类型/属性色主要来自语义高亮，
// 纯 TextMate 的 entity.name.function 在多数主题无配色规则，函数名会回落成白色。
// 仅接管 TextMate 有缺口的部分（function/type/property），variable 一并给出以统一。
// ============================================================================
const SEMANTIC_TOKEN_TYPES = ['function', 'type', 'property', 'variable', 'constant', 'class'];
const SEMANTIC_FUNCTION = 0;
const SEMANTIC_TYPE = 1;
const SEMANTIC_PROPERTY = 2;
const SEMANTIC_VARIABLE = 3;
const SEMANTIC_CONSTANT = 4;
const SEMANTIC_CLASS = 5;

// 不作为函数调用的关键字（后面跟 ( 的控制结构）
const CALL_EXCLUDE = new Set([
    'if', 'else', 'for', 'match', 'while', 'switch', 'fn', 'function', 'catch',
    'new', 'return', 'use', 'echo', 'die', 'exit', 'list', 'unset', 'declare',
    'eval', 'include', 'require', 'elseif', 'export'
]);

interface SemanticTokenSpan { startChar: number; length: number; typeIdx: number; }

// 标记行内哪些字符是"代码"（排除字符串与注释内容）
function computeCodeMask(line: string, stateRef: { blockComment: boolean }): boolean[] {
    const mask = new Array<boolean>(line.length).fill(false);
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        const n = line[i + 1];
        if (stateRef.blockComment) {
            if (c === '*' && n === '/') { stateRef.blockComment = false; i++; }
            continue;
        }
        if (c === '/' && n === '/') break; // 行注释
        if (c === '/' && n === '*') { stateRef.blockComment = true; i++; continue; }
        if (c === '"' || c === "'") {
            const quote = c;
            i++;
            while (i < line.length) {
                if (line[i] === '\\') { i++; }
                else if (line[i] === quote) { break; }
                i++;
            }
            continue;
        }
        mask[i] = true;
    }
    return mask;
}

function scanSemanticLine(line: string, stateRef: { blockComment: boolean }): SemanticTokenSpan[] {
    const mask = computeCodeMask(line, stateRef);
    const found = new Map<number, { length: number; typeIdx: number }>();
    const add = (start: number, length: number, typeIdx: number) => {
        if (start < 0 || !mask[start] || !mask[start + length - 1]) return;
        const existing = found.get(start);
        // 数值小的类型优先（function > type > property > variable）
        if (existing === undefined || typeIdx < existing.typeIdx) found.set(start, { length, typeIdx });
    };

    // 函数：声明名 function name / fn name，调用 name(
    for (const m of line.matchAll(/\b(?:function|fn)\s+([A-Za-z_]\w*)/g)) {
        add(m.index! + m[0].length - m[1].length, m[1].length, SEMANTIC_FUNCTION);
    }
    // 调用：排除 :: 前缀（静态方法 legs() 是成员访问）、new 前缀（构造调用是类名）与匿名函数关键字
    for (const m of line.matchAll(/(?<!::)(?<!new\s)\b([A-Za-z_]\w*)\s*\(/g)) {
        if (!CALL_EXCLUDE.has(m[1])) add(m.index!, m[1].length, SEMANTIC_FUNCTION);
    }
    // new 类名 → type（不用 class token：部分主题对 semantic class 无配色映射，会白掉）
    for (const m of line.matchAll(/\bnew\s+(\\?[A-Za-z_][\w\\]*)/g)) {
        add(m.index! + m[0].length - m[1].length, m[1].length, SEMANTIC_TYPE);
    }
    // instanceof 类名 → type
    for (const m of line.matchAll(/\binstanceof\s+(\\?[A-Za-z_][\w\\]*)/g)) {
        add(m.index! + m[0].length - m[1].length, m[1].length, SEMANTIC_TYPE);
    }
    // 变量声明的类类型 $a:Animal → type（基本类型由上方 type 规则覆盖，同位同色无冲突）
    for (const m of line.matchAll(/\$[A-Za-z_]\w*\s*:\s*(\\?[A-Z][\w\\]*)/g)) {
        add(m.index! + m[0].length - m[1].length, m[1].length, SEMANTIC_TYPE);
    }
    // 类型：基本类型 / voidptr / cfun / C_ 句柄
    for (const m of line.matchAll(/\b(?:voidptr|bool|string|i8|i16|i32|i64|u8|u16|u32|u64|int|float|f32|f64|void|cfun)\b/g)) {
        add(m.index!, m[0].length, SEMANTIC_TYPE);
    }
    // weak<T> 弱引用（14.可空类型 §weak）：weak 为类型色，泛型参数类名单独 class 色
    for (const m of line.matchAll(/\bweak\s*<\s*((?:\\)?[A-Za-z_][\w\\]*)\s*>/g)) {
        add(m.index!, 4, SEMANTIC_TYPE);
        add(m.index! + m[0].length - m[1].length, m[1].length, SEMANTIC_CLASS);
    }
    for (const m of line.matchAll(/\bC_[A-Z][A-Za-z0-9_]*\b/g)) {
        add(m.index!, m[0].length, SEMANTIC_TYPE);
    }
    // 属性：->member
    for (const m of line.matchAll(/->\s*([A-Za-z_]\w*)/g)) {
        add(m.index! + m[0].length - m[1].length, m[1].length, SEMANTIC_PROPERTY);
    }
    // 变量
    for (const m of line.matchAll(/\$[A-Za-z_]\w*/g)) {
        add(m.index!, m[0].length, SEMANTIC_VARIABLE);
    }
    // 常量：全大写标识符赋值位（LEGS = 4）与 :: 访问位（static::LEGS）；排除 C_ 句柄
    for (const m of line.matchAll(/(?<![\w$.])(?:const\s+)?([A-Z][A-Z0-9_]+)\s*=(?!=)/g)) {
        const start = m.index! + m[0].length - m[1].length;
        add(start, m[1].length, SEMANTIC_CONSTANT);
    }
    for (const m of line.matchAll(/::\s*([A-Z][A-Z0-9_]+)\b/g)) {
        add(m.index! + m[0].length - m[1].length, m[1].length, SEMANTIC_CONSTANT);
    }
    return [...found.entries()].map(([startChar, v]) => ({ startChar, length: v.length, typeIdx: v.typeIdx }));
}

connection.languages.semanticTokens.on((params: SemanticTokensParams): SemanticTokens => {
    const document = documents.get(params.textDocument.uri);
    if (!document) return { data: [] };
    const lines = document.getText().split(/\r?\n/);
    const data: uinteger[] = [];
    const stateRef = { blockComment: false };
    let prevLine = 0;
    let prevChar = 0;
    for (let i = 0; i < lines.length; i++) {
        // 预处理指令行不参与语义染色：#include <string.h> 的 string 不该被 TPHP 词表误染
        if (/^\s*#/.test(lines[i])) continue;
        const spans = scanSemanticLine(lines[i], stateRef).sort((a, b) => a.startChar - b.startChar);
        for (const s of spans) {
            data.push(i - prevLine, s.startChar - (i === prevLine ? prevChar : 0), s.length, s.typeIdx, 0);
            prevLine = i;
            prevChar = s.startChar;
        }
    }
    return { data };
});

// Make the text document manager listen on the connection
documents.listen(connection);

// Listen on the connection
connection.listen();
