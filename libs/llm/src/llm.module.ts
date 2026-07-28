import { Global, Module } from "@nestjs/common";
import { LLM_PROVIDER_FACTORY } from "@harness/core";
import { PersistenceModule } from "@harness/persistence";
import { CREDENTIAL_RESOLVER, DbCredentialResolver, EnvCredentialResolver } from "./credential-resolver";
import { ProviderFactory } from "./provider.factory";

@Global()
@Module({
    imports: [PersistenceModule],
    providers: [
        EnvCredentialResolver,
        DbCredentialResolver,
        { provide: CREDENTIAL_RESOLVER, useExisting: DbCredentialResolver },
        ProviderFactory,
        { provide: LLM_PROVIDER_FACTORY, useExisting: ProviderFactory },
    ],
    exports: [LLM_PROVIDER_FACTORY],
})
export class LlmModule {}
