# Application backend architecture

The Express modular monolith owns application sessions and feature data. The application PostgreSQL database also stores University Guide content, pgvector indexes and AI spending records. SIS-API supplies institutional identity and academics over authenticated HTTP. Private R2 serves authorized media and APK downloads.

[Backend module guide](../architecture.md) · [System architecture and editable diagrams](https://github.com/alialnabulsi/Balamandian/tree/dev/Docs/architecture)

| Area                   | Diagram and contract                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity               | [Authentication and identity](01-authentication-identity.svg) · [Authentication API](../authentication.md)                                                          |
| Activity and messaging | [Notifications](05-notifications.svg) · [Messaging and groups](06-messaging-groups.svg) · [Messaging API](../messaging.md)                                          |
| Guide and Assistant    | [AI Assistant](08-ai-assistant.svg) · [Guide and knowledge indexing](09-university-guide-knowledge-indexing.svg) · [Guide and AI contract](../guide-ai-contract.md) |
| Academic integration   | [Academic integration and Scheduler](11-academic-integration-scheduler.svg) · [SIS boundary](../sis-tools-contract.md)                                              |
| Media                  | [Media management](13-media-management.svg) · [Storage and rollout](../production-deployment.md)                                                                    |
| Expo                   | [Account reservation and APK distribution](14-demo-account-reservation-apk.svg) · [Reservation API](../demo-reservations.md)                                        |
