import { Module } from "@nestjs/common";
import { ToolsController } from "./tools.controller";

// Named ToolsHttpModule, not ToolsModule — @harness/tools already exports a
// ToolsModule (the tool registry + builtin tools); this one just adds the
// GET /v1/tools HTTP surface over it, and the name clash would otherwise
// force an import alias in app.module.ts.
@Module({ controllers: [ToolsController] })
export class ToolsHttpModule {}
