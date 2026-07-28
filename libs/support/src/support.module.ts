import { Global, Module } from "@nestjs/common";
import { APPROVAL_SERVICE, ARTIFACT_STORE, CLOCK, POLICY_RESOLVER } from "@harness/core";
import { SystemClock } from "./clock.provider";
import { DefaultPolicyResolver } from "./policy-resolver.provider";
import { UnimplementedApprovalService } from "./approval.service";
import { FilesystemArtifactStore } from "./artifact-store.provider";

@Global()
@Module({
    providers: [
        { provide: CLOCK, useClass: SystemClock },
        { provide: POLICY_RESOLVER, useClass: DefaultPolicyResolver },
        { provide: APPROVAL_SERVICE, useClass: UnimplementedApprovalService },
        { provide: ARTIFACT_STORE, useClass: FilesystemArtifactStore },
    ],
    exports: [CLOCK, POLICY_RESOLVER, APPROVAL_SERVICE, ARTIFACT_STORE],
})
export class SupportModule {}
