# Cognexa Android companion — internal test

This is a native Android notebook and secure browser-backed Cognexa workspace launcher, not a full native port. Native notes can be created offline, saved locally, cleared and shared only by explicit Android Sharesheet action. The native study checklist persists on device. Online routes use fixed HTTPS URLs in Chrome Custom Tabs, preserving browser authentication; no WebView injection or payment SDK. No backend mutations or paid AI calls during build/test. No Android runtime permission required. Local notes are not uploaded or synced; app backup disabled. Online availability depends on the original hosted app. Direct SPA routes /catalog and /auth/login returned 404 in live GET checks; the app opens the home route for in-site navigation. Availability remains a hosted deployment gate. AI tutor remains unavailable in hosted Cognexa pilot.

## Build
Install Android Studio/SDK 36 and JDK 17, Gradle 8.13. From this directory: `gradle :app:testDebugUnitTest :app:assembleDebug :app:lintDebug`. Install app/build/outputs/apk/debug/app-debug.apk on your own Android phone (test application ID suffix .test). `gradle :app:bundleRelease` produces an unsigned AAB; secure owner-controlled upload key and Play app signing needed separately. Never commit keys. Do not distribute this debug APK as production.

## Before Play Store
Review genuine Android device test (including accessibility, browser sign-in and service availability); audit original live service privacy policy/data safety, account deletion and payment/AI terms; complete Play Console developer verification, package/name checks, closed testing and store review. Browser-backed functionality is not evidence of Google Play approval. No publication, sign-up or payment performed.
