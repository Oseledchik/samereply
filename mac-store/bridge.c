#include <node_api.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern void sameReplyStore(const char *, uintptr_t, void (*)(uintptr_t, const char *));

static void deliver(napi_env env, napi_value callback, void *context, void *data) {
    if (env && callback) {
        napi_value json, receiver;
        napi_get_undefined(env, &receiver);
        napi_create_string_utf8(env, data, NAPI_AUTO_LENGTH, &json);
        napi_call_function(env, receiver, callback, 1, &json, NULL);
    }
    free(data);
}

static void reply(uintptr_t context, const char *json) {
    napi_threadsafe_function callback = (napi_threadsafe_function)context;
    char *copy = strdup(json);
    if (napi_call_threadsafe_function(callback, copy, napi_tsfn_nonblocking) != napi_ok) free(copy);
    napi_release_threadsafe_function(callback, napi_tsfn_release);
}

static napi_value request(napi_env env, napi_callback_info info) {
    napi_value args[2], label;
    size_t count = 2;
    char command[20];
    napi_threadsafe_function callback;
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 2 ||
        napi_get_value_string_utf8(env, args[0], command, sizeof(command), NULL) != napi_ok ||
        napi_create_string_utf8(env, "SameReplyStore", NAPI_AUTO_LENGTH, &label) != napi_ok ||
        napi_create_threadsafe_function(env, args[1], NULL, label, 0, 1, NULL, NULL, NULL, deliver, &callback) != napi_ok) {
        napi_throw_error(env, NULL, "Invalid StoreKit request");
        return NULL;
    }
    sameReplyStore(command, (uintptr_t)callback, reply);
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "request", NAPI_AUTO_LENGTH, request, NULL, &fn);
    return fn;
}
