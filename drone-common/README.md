# drone-common

Shared dependency-free code that runs in a browser and in Node.js.

## Overview

`drone-common` holds code with no external dependencies, so the same module can run in a browser and in Node.js. Today it exports the code-region transform used to avoid rewriting text that sits inside code fences or inline code (for example `transformOutsideCodeRegions`).

Keep this package dependency-free. If a helper needs a heavy dependency or Node-only built-ins, it does not belong here.

## Install

```bash
npm install drone-common
```

## Exports

- `.` — `transformOutsideCodeRegions`, which applies a transform to prose while leaving code regions untouched.

## Dependencies

None.

## License

MIT
