import { Global, Module } from "@nestjs/common";
import { TRACE_RECORDER } from "@harness/core";
import { PersistenceModule } from "@harness/persistence";
import { PricingRepository } from "./pricing.repository";
import { CostCalculator } from "./cost-calculator.service";
import { ConsoleTraceRecorder } from "./console-trace-recorder.service";

@Global()
@Module({
    imports: [PersistenceModule],
    providers: [
        PricingRepository,
        CostCalculator,
        { provide: TRACE_RECORDER, useClass: ConsoleTraceRecorder },
    ],
    exports: [TRACE_RECORDER, CostCalculator, PricingRepository],
})
export class TelemetryModule {}
