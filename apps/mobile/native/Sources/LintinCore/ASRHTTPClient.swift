// Compatibility names preserve ASR callers while both provider domains share only HTTP safety.
// ASR and LLM credentials, payloads, capabilities and audit tasks remain separate.
typealias ASRTransportError = ProviderTransportError
typealias ASRHTTPResponse = ProviderHTTPResponse
typealias ASRHTTPTransport = ProviderHTTPTransport
typealias ASRHTTPClient = ProviderHTTPClient
