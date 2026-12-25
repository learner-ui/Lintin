"""Domain errors shared by AI stores, services, and HTTP adapters."""


class AIServiceError(ValueError):
    pass


class AIProviderNotFound(AIServiceError):
    pass


class AIProviderValidationError(AIServiceError):
    pass


class AIProviderConflict(AIServiceError):
    pass


class AIProviderSecretError(AIServiceError):
    pass


class AIRunNotFound(AIServiceError):
    pass


class AIRunAlreadyRunning(AIServiceError):
    pass
