import { Global, Module } from "@nestjs/common";
import { EMBEDDING_PROVIDER, LLM_PROVIDER_FACTORY } from "@harness/core";
import { PersistenceModule } from "@harness/persistence";
import { CREDENTIAL_RESOLVER, DbCredentialResolver, EnvCredentialResolver } from "./credential-resolver";
import { ProviderFactory } from "./provider.factory";
import { OpenAiEmbeddingProvider } from "./openai-embedding.provider";

@Global()
@Module({
    imports: [PersistenceModule],
    providers: [
        EnvCredentialResolver,
        DbCredentialResolver,
        { provide: CREDENTIAL_RESOLVER, useExisting: DbCredentialResolver },
        ProviderFactory,
        { provide: LLM_PROVIDER_FACTORY, useExisting: ProviderFactory },
        OpenAiEmbeddingProvider,
        { provide: EMBEDDING_PROVIDER, useExisting: OpenAiEmbeddingProvider },
    ],
    exports: [CREDENTIAL_RESOLVER, LLM_PROVIDER_FACTORY, EMBEDDING_PROVIDER],
})
export class LlmModule {}
