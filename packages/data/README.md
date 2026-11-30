# OX Data

This package owns SQL migrations, repository implementations, transaction boundaries and query composition.

Application and domain packages must not import a SQL client. Repository methods always receive an authenticated workspace context and scope reads/writes by `workspace_id`. Agent jobs persist their workspace/principal context and revalidate it before any sensitive operation.

Credentials are encrypted at rest or stored by reference to a managed secret vault. Never serialize credential ciphertext or provider tokens into client responses.
