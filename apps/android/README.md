# OX Android

The Android application is a native client of the same OX backend used by the web application.

Native-specific responsibilities include secure session storage, push notification registration, deep links, safe-area/navigation behavior, attachment selection and quick approval/review interactions.

Do not implement a second agent runtime, provider integration, content generator, approval engine or scheduler in Android. Those capabilities belong to the shared backend and application packages.

The Android client is intentionally not scaffolded with a separate domain implementation.
