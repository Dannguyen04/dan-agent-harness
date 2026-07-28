// Decorators like @Injectable() call Reflect.defineMetadata at class
// declaration time, so this must be imported before any harness module is
// loaded — matches what apps/api/src/main.ts does at boot for the real app.
import "reflect-metadata";
