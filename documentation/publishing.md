# 源码发布检查

## 可以提交

- `.env.example`、`.gitignore`、`README.md`
- `package.json`、`package-lock.json`
- `index.html`、`tsconfig.json`、`vite.config.ts`
- `electron/`、`public/`、`scripts/`、`src/`、`test/`
- `documentation/`

## 不提交

- `.env` 和其他真实配置文件
- `data/`、`evaluation/`、`output/` 中的录音、任务、日志、转写和评估结果
- `models/`、`.venv*`、`node_modules/`
- `dist/`、`release/`、覆盖率和其他构建产物
- 本机会议记录、工作计划、内部测试文档和参考项目

## 发布前检查

```bash
npm test
npm run check
npm run build
git status --short --ignored
git diff --cached --name-only
```

提交时按“可以提交”列表逐项添加，不使用覆盖整个工作区的批量添加命令。密钥扫描只报告文件、行号和命中类型，不输出疑似密钥原文。
