import { Global, Module } from "@nestjs/common";
import { MEMORY_MANAGER } from "@harness/core";
import { CoreHarnessModule } from "@harness/core";
import { PersistenceModule } from "@harness/persistence";
import { PostgresMemoryManager } from "./postgres-memory.service";

@Global()
@Module({
    imports: [PersistenceModule, CoreHarnessModule],
    providers: [{ provide: MEMORY_MANAGER, useClass: PostgresMemoryManager }],
    exports: [MEMORY_MANAGER],
})
export class MemoryModule {}
