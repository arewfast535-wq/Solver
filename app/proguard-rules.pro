# Standard Android R8 rules: the app uses no reflection or dynamic code
# loading, and the libraries (OkHttp, Compose, AndroidX) ship their own
# consumer rules, so no custom keep or obfuscation exceptions are needed.
# Keep this file free of broad -dontwarn / keep rules.
