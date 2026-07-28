import { Global, Module } from "@nestjs/common";
import { TRACE_RECORDER } from "@harness/core";
import { PersistenceModule } from "@harness/persistence";
import { PricingRepository } from "./pricing.repository";
import { CostCalculator } from "./cost-calculator.service";
import { PrismaTraceRecorder } from "./prisma-trace-recorder.service";

@Global()
@Module({
    imports: [PersistenceModule],
    providers: [
        PricingRepository,
        CostCalculator,
        { provide: TRACE_RECORDER, useClass: PrismaTraceRecorder },
    ],
    exports: [TRACE_RECORDER, CostCalculator, PricingRepository],
})
export class TelemetryModule {}
