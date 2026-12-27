# Knowledge models through LiteLLM

The knowledge application and worker use LiteLLM as their only model gateway.
Supplier credentials and upstream model names stay in the LiteLLM deployment.
The knowledge repository contains no supplier credentials.

## Server configuration

Real model mode requires:

```text
KB_EXTERNAL_MODEL_MODE=real
LITELLM_BASE_URL=http://127.0.0.1:4000
LITELLM_API_KEY_REF=env:LITELLM_KNOWLEDGE_API_KEY
KB_MODEL_CATALOG_FILE=/app/knowledge-model-catalog.json
```

Inject `LITELLM_KNOWLEDGE_API_KEY` from a protected environment file or secret
manager. Never put it in a `NEXT_PUBLIC_` variable, the database, a browser
request, source control, or logs.

In Compose, the application and worker join the private `model-gateway` network
and use `http://litellm:4000`. The LiteLLM port is not exposed by this Compose
project.

## Catalog authority

`deploy/config/litellm-knowledge-models.json` is the server authority for model
type, capabilities, roles, and fixed embedding dimensions. The LiteLLM virtual
key's `/v1/models` response determines which catalog entries are authorized.
Both conditions must hold before a model can be selected or invoked.

The catalog contains only LiteLLM logical aliases. Do not add supplier URLs,
supplier model identifiers, or credentials to it.

An embedding alias is permanently tied to its declared dimension. A different
dimension requires a new alias and a rebuild of indexes using the old alias.
`llm.deepseek-v4-pro` is text-only. `llm.deepseek-flash` and `llm.kimi-k3`
have vision capability. Every call validates the returned vector length against
the declaration.

## Cutover

This cutover intentionally disables legacy AIProxy bindings instead of routing
them through the new gateway:

1. Rotate any virtual key that was exposed outside the protected environment,
   then update every authorized client.
2. Deploy the application and worker with the LiteLLM settings and catalog.
3. Existing bindings that lack a `gateway: litellm` marker are treated as legacy
   and cannot be invoked. Their source data, binding documents, and vector data
   are retained during the rollback window.
4. An administrator selects text, image, and embedding models for each affected
   knowledge space. Saving a new embedding model starts the existing rebuild
   workflow.
5. Vector search remains unavailable until the new index succeeds. A failed
   rebuild does not reactivate the old model or expose partial vectors.

After verification, old vector data and legacy binding documents may be removed
by the normal retention process. AIProxy services and credentials are not a
runtime dependency and must not be restored as a fallback.
