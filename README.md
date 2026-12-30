# TinyPHP for Visual Studio Code

VS Code IDE 插件，为 TinyPHP 语言提供全面的开发体验支持。

## 关于 TinyPHP

[TinyPHP](https://github.com/tphp-lang/TinyPHP) 是一门编译型、静态类型的语言，语法形态借鉴 PHP，编译目标为 C。本扩展的语法定义严格对齐规范（`TinyPHP/doc/grammar`，01~18 章；`.tp` 文件、`function main(): void` 入口、无游离代码）。

## 功能

### 语法高亮

按 `TinyPHP/doc/grammar` 规范高亮：
- 四种类型声明：`class` / `struct` / `interface` / `enum`
- 变量与常量：`[var] $name[:Type]`、`[const] NAME[:Type]`
- 控制流：`if` / `else if` / `match` / `for`（单一循环关键字）/ `goto`
- 类型：`i8`…`u64`、`int` / `float` / `f32` / `f64`、`bool` / `string` / `void`，以及 `?T`、`!T`、`T[]`
- C 互操作（18 章）：`voidptr` / `&T` / `cfun(...): R` / `extern fn` / `#include` 等预处理指令 / `#[export]`
- 运算符：`->` / `?->` / `::`、`..`、`in` / `!in`、`|>` 与 `##` 占位符、`or { }` 兜底块、一元 `*` 解引用
- 字符串插值、`heredoc` / `nowdoc`、文档注释

### 智能感知 (IntelliSense)

- **自动补全**: 规范内关键字、类型、13 个内置函数（`print`/`println`/`printf`/`error`/`panic`/`strval`/`intval`/`floatval`/`boolval`/`cStr`/`strFromC`/`cAlloc`/`cFree`）、8 个预定义常量与 name-first 代码片段
- **悬停信息**: 内置函数、关键字、类型与预定义常量文档
- **签名帮助**: 内置函数参数提示
- **代码片段**: 规范内模板（main、function、fn、struct、classc、for、match、or、panic 等，参数与成员均为 `$name: type` name-first 写法）

### 诊断 (Diagnostics)

- 提示规范外写法（PHP 标签、`while`/`foreach`/`switch`/`try`/`trait`/`yield`、规范外运算符等）
- 类型边界检查：`?` 紧贴类型、禁止 `?void` / `!?int`、常量不可可空
- 参数类型必填（`$name: type`）、引用/可变参数组合约束、无类型无值的变量；兼容期旧式 `type $name` 参数与编译器一致仅提示弃用 Warning（每参数列表至多一条）
- 大括号不匹配与未使用变量/常量检查

### 代码导航

- 文档符号大纲（类、函数、命名空间）
- 跳转到定义（函数、类、变量）

## 安装

### 从源码构建

```bash
# 克隆仓库
git clone https://github.com/tphp-lang/vscode-tinyphp.git
cd vscode-tinyphp

# 安装依赖（根目录 + 服务端）
npm install
cd server && npm install && cd ..

# 编译语言服务器（产出 server/out）
npx tsc -b server/tsconfig.json

# 打包为 .vsix（vsce 会自动执行 webpack 产出 lib/extension.js）
npx vsce package
```

> **⚠️ 如果 `npx` 被 Bun 接管**（运行 `where npx` 指向 `...\.bun\bin\npx.exe`），`npx vsce package` 会因 `vsce` 内部的 `tar` → `duplexify` → `stream-shift` 链在 Bun 运行时下不兼容而崩溃，报错形如 `TypeError: null is not an object (evaluating 'state.buffer[0].length')`。
>
> 推荐方案：本项目已将 `@vscode/vsce` 加入 `devDependencies`，直接用 Node.js 调用，彻底绕开 `npx`/Bun：
>
> ```bash
> # 安装依赖（含 @vscode/vsce）
> npm install
>
> # 编译语言服务器
> node node_modules/typescript/bin/tsc -b server/tsconfig.json
>
> # 打包
> node node_modules/@vscode/vsce/vsce package
> ```
>
> 发布同理：`node node_modules/@vscode/vsce/vsce publish`

### 开发模式

1. 在 VS Code 中打开项目
2. 按 `F5` 启动扩展开发窗口
3. 打开 `.tp` 文件进行测试

### 调试

- **仅运行扩展**: 选择 "Run Extension" 配置按 F5
- **调试服务器**: 选择 "Run Extension (Server Debug)" 按 F5，然后选择 "Attach to Server" 附加调试器

## 配置

```json
{
    "tinyphp.runtime": null,            // 自定义 Node.js 运行时路径
    "tinyphp.maxMemory": 1024,          // 语言服务器最大内存 (MB)
    "tinyphp.trace.server": "off",      // LSP 通信追踪
    "tinyphp.diagnostics.enable": true, // 启用诊断
    "tinyphp.completion.enable": true,  // 启用自动补全
    "tinyphp.hover.enable": true,       // 启用悬停信息
    "tinyphp.signatureHelp.enable": true, // 启用签名帮助
    "tinyphp.compilerPath": "",         // 编译器安装根目录（含 lib/），用于库函数/类的悬停注解
    "tinyphp.files.exclude": [          // 排除分析的文件
        "**/.git/**",
        "**/node_modules/**",
        "**/vendor/**"
    ],
    "tinyphp.files.associations": [     // 文件关联（规范后缀为 .tp）
        "*.tp"
    ]
}
```

悬停说明：除内置词表外，会自动索引**当前工作目录**与 `tinyphp.compilerPath/lib/` 下 `.tp` 文件里的 `/** ... */` 注解（如 `Os\File::eachChunk`）；配置变更后自动重建索引。

## 项目结构

```
vscode-tinyphp/
├── package.json                          # 扩展清单
├── language-configuration.json           # 语言配置
├── syntaxes/
│   └── tinyphp.tmLanguage.json           # TextMate 语法高亮
├── snippets/
│   └── tinyphp.json                      # 代码片段
├── src/
│   ├── extension.ts                      # 扩展入口 (LSP 客户端)
│   └── middleware.ts                     # LSP 中间件
├── server/
│   ├── package.json                      # 语言服务器配置
│   ├── tsconfig.json                     # 服务器 TS 配置
│   └── src/
│       ├── server.ts                     # 语言服务器主程序
│       └── tinyphp-parser.ts             # 补全/文档数据
├── images/
│   └── tinyphp-icon.png                  # 扩展图标
└── .vscode/
    ├── launch.json                       # 调试配置
    └── tasks.json                        # 构建任务
```

## 架构

本插件采用经典的 **LSP 客户端-服务器架构**：

```
┌────────────────────────────────────────┐
│  VS Code                                │
│  ┌──────────────────────────────────┐  │
│  │  vscode-tinyphp (客户端)          │  │
│  │  - 激活/停用管理                  │  │
│  │  - LanguageClient 生命周期        │  │
│  │  - 语言配置                       │  │
│  │  - 设置合并中间件                  │  │
│  └─────────────┬────────────────────┘  │
│                │ LSP (IPC)             │
│  ┌─────────────▼────────────────────┐  │
│  │  tinyphp-language-server (服务端) │  │
│  │  - 文档验证/诊断                  │  │
│  │  - 补全引擎                       │  │
│  │  - 悬停信息                       │  │
│  │  - 签名帮助                       │  │
│  │  - 文档符号                       │  │
│  │  - 跳转定义                       │  │
│  └──────────────────────────────────┘  │
└────────────────────────────────────────┘
```

## 许可证

MIT License
