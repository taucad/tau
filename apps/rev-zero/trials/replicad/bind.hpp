// A small typed bridge from JavaScriptCore's C API to C++ classes. The C API is the same on
// iOS, macOS and WebKitGTK.
#pragma once
#include <JavaScriptCore/JavaScript.h>
#include <Standard_Failure.hxx>
#include <Standard_Handle.hxx>
#include <Standard_Transient.hxx>
#include <Standard_Type.hxx>
#include <Precision.hxx>
#include <Geom2d_Curve.hxx>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

namespace js {
using Ctx = JSContextRef;
using Val = JSValueRef;

struct Class;
struct Box { Class* type; void* ptr; void (*drop)(void*); };
using Call = std::function<bool(Ctx, void* self, size_t, const Val*, Val*)>;
struct Class {
  std::string name;
  Class* base = nullptr;
  void* (*up)(void*) = nullptr;
  JSObjectRef proto = nullptr;
  std::vector<Call> ctors;
  std::map<std::string, std::vector<Call>> methods, statics;
};
template <class T> Class& classOf() { static Class c; return c; }
inline std::map<std::string, Class*>& transients() { static std::map<std::string, Class*> m; return m; }
inline std::vector<Class*>& registry() { static std::vector<Class*> v; return v; }
inline JSClassRef& instanceClass() { static JSClassRef c; return c; }
inline size_t& calls() { static size_t n = 0; return n; }

inline std::string text(Ctx c, Val v) {
  JSStringRef s = JSValueToStringCopy(c, v, nullptr);
  if (!s) return "?";
  std::string out(JSStringGetMaximumUTF8CStringSize(s), 0);
  out.resize(JSStringGetUTF8CString(s, out.data(), out.size()) - 1);
  JSStringRelease(s);
  return out;
}
struct Str { JSStringRef s; Str(const std::string& t) : s(JSStringCreateWithUTF8CString(t.c_str())) {} ~Str() { JSStringRelease(s); } operator JSStringRef() const { return s; } };
inline Val string(Ctx c, const std::string& t) { return JSValueMakeString(c, Str(t)); }
inline Val error(Ctx c, const std::string& t) { Val a = string(c, t); return JSObjectMakeError(c, 1, &a, nullptr); }

inline Box* boxOf(Ctx c, Val v) {
  return JSValueIsObjectOfClass(c, v, instanceClass()) ? static_cast<Box*>(JSObjectGetPrivate(const_cast<JSObjectRef>(v))) : nullptr;
}
inline void* cast(Box* b, Class* want) {
  if (!b || !b->ptr) return nullptr;
  void* p = b->ptr;
  for (Class* t = b->type; t; p = t->up ? t->up(p) : p, t = t->base) if (t == want) return p;
  return nullptr;
}
inline Val wrap(Ctx c, Class& t, void* p, void (*drop)(void*)) {
  JSObjectRef o = JSObjectMake(c, instanceClass(), new Box{&t, p, drop});
  JSObjectSetPrototype(c, o, t.proto);
  return o;
}

template <class E> std::vector<std::pair<const char*, E>>& names();  // enums are strings in JavaScript

template <class A, class = void> struct Arg {  // classes, by reference or value
  using T = std::remove_cv_t<std::remove_reference_t<A>>;
  static bool ok(Ctx c, Val v) { return cast(boxOf(c, v), &classOf<T>()) != nullptr; }
  static T& get(Ctx c, Val v) { return *static_cast<T*>(cast(boxOf(c, v), &classOf<T>())); }
};
template <class A> struct Arg<A, std::enable_if_t<std::is_arithmetic_v<A> && !std::is_same_v<A, bool>>> {
  static bool ok(Ctx c, Val v) { return JSValueIsNumber(c, v); }
  static A get(Ctx c, Val v) { return static_cast<A>(JSValueToNumber(c, v, nullptr)); }
};
template <> struct Arg<bool> {
  static bool ok(Ctx c, Val v) { return JSValueIsBoolean(c, v); }
  static bool get(Ctx c, Val v) { return JSValueToBoolean(c, v); }
};
template <class A> struct Arg<A, std::enable_if_t<std::is_enum_v<A>>> {
  static bool ok(Ctx c, Val v) { return JSValueIsString(c, v); }
  static A get(Ctx c, Val v) { auto s = text(c, v); for (auto& [n, e] : names<A>()) if (s == n) return e; throw std::runtime_error("unknown option " + s); }
};
template <class T> struct Arg<opencascade::handle<T>> {
  static bool ok(Ctx c, Val v) { return Arg<T&>::ok(c, v); }
  static opencascade::handle<T> get(Ctx c, Val v) { return opencascade::handle<T>(&Arg<T&>::get(c, v)); }
};

using Curves2d = std::pair<opencascade::handle<Geom2d_Curve>, opencascade::handle<Geom2d_Curve>>;
template <class R> struct Ret { static Val to(Ctx c, const R& r) {
  if constexpr (std::is_same_v<R, bool>) return JSValueMakeBoolean(c, r);
  else if constexpr (std::is_arithmetic_v<R>) return JSValueMakeNumber(c, static_cast<double>(r));
  else if constexpr (std::is_enum_v<R>) { for (auto& [n, e] : names<R>()) if (e == r) return string(c, n); return JSValueMakeUndefined(c); }
  else if constexpr (std::is_same_v<R, std::string>) return string(c, r);
  else if constexpr (std::is_same_v<R, Val>) return r;
  else if constexpr (std::is_same_v<R, std::vector<double>>) { static const char* keys[] = {"UMin", "UMax", "VMin", "VMax"}; JSObjectRef o = JSObjectMake(c, nullptr, nullptr); for (size_t i = 0; i < r.size(); i++) JSObjectSetProperty(c, o, Str(keys[i]), JSValueMakeNumber(c, r[i]), 0, nullptr); return o; }
  else return wrap(c, classOf<R>(), new R(r), [](void* p) { delete static_cast<R*>(p); });
} };
inline Val fromTransient(Ctx c, Standard_Transient* p, Class& declared, void* asDeclared) {
  p->IncrementRefCounter();
  auto drop = [](void* q) { auto* t = static_cast<Standard_Transient*>(q); if (t->DecrementRefCounter() == 0) t->Delete(); };
  // OCCT's reference-counted classes are single-inheritance, so the address is the object.
  auto found = transients().find(p->DynamicType()->Name());
  (void)asDeclared;
  return wrap(c, found == transients().end() ? declared : *found->second, p, drop);
}
template <class T> struct Ret<opencascade::handle<T>> { static Val to(Ctx c, const opencascade::handle<T>& h) {
  return h.IsNull() ? JSValueMakeNull(c) : fromTransient(c, h.get(), classOf<T>(), h.get());
} };

template <> struct Ret<Curves2d> { static Val to(Ctx c, const Curves2d& r) {
  JSObjectRef o = JSObjectMake(c, nullptr, nullptr);
  JSObjectSetProperty(c, o, Str("Curve1"), Ret<opencascade::handle<Geom2d_Curve>>::to(c, r.first), 0, nullptr);
  JSObjectSetProperty(c, o, Str("Curve2"), Ret<opencascade::handle<Geom2d_Curve>>::to(c, r.second), 0, nullptr);
  return o;
} };

template <class F> struct Fn : Fn<decltype(&F::operator())> {};
template <class L, class R, class... A> struct Fn<R (L::*)(A...) const> { using Result = std::decay_t<R>; using Args = std::tuple<A...>; };

template <class Args, size_t Skip, class F, size_t... I>
bool invoke(const F& f, Ctx c, void* self, size_t n, const Val* v, Val* out, std::index_sequence<I...>) {
  if (n != sizeof...(I) || !(Arg<std::tuple_element_t<I + Skip, Args>>::ok(c, v[I]) && ...)) return false;
  auto run = [&]() -> decltype(auto) {
    if constexpr (Skip) return f(*static_cast<std::remove_reference_t<std::tuple_element_t<0, Args>>*>(self), Arg<std::tuple_element_t<I + Skip, Args>>::get(c, v[I])...);
    else return f(Arg<std::tuple_element_t<I + Skip, Args>>::get(c, v[I])...);
  };
  using R = std::decay_t<decltype(run())>;
  if constexpr (std::is_void_v<R>) { run(); *out = JSValueMakeUndefined(c); } else *out = Ret<R>::to(c, run());
  return true;
}
template <size_t Skip, class F> Call call(F f) {
  using Args = typename Fn<F>::Args;
  return [f](Ctx c, void* self, size_t n, const Val* v, Val* out) {
    return invoke<Args, Skip>(f, c, self, n, v, out, std::make_index_sequence<std::tuple_size_v<Args> - Skip>{});
  };
}

template <class T> struct Def {
  Class& c = classOf<T>();
  explicit Def(const char* name) { c.name = name; registry().push_back(&c); if constexpr (std::is_base_of_v<Standard_Transient, T>) transients()[name] = &c; }
  template <class B> Def& base() { c.base = &classOf<B>(); c.up = [](void* p) -> void* { return static_cast<B*>(static_cast<T*>(p)); }; return *this; }
  template <class... A> Def& ctor() {
    c.ctors.push_back([](Ctx x, void*, size_t n, const Val* v, Val* out) { return make<A...>(x, n, v, out, std::index_sequence_for<A...>{}); });
    return *this;
  }
  template <class F> Def& m(const char* n, F f) { c.methods[n].push_back(call<1>(f)); return *this; }
  template <class F> Def& s(const char* n, F f) { c.statics[n].push_back(call<0>(f)); return *this; }
 private:
  template <class... A, size_t... I> static bool make(Ctx x, size_t n, const Val* v, Val* out, std::index_sequence<I...>) {
    if (n != sizeof...(A) || !(Arg<A>::ok(x, v[I]) && ...)) return false;
    T* p = new T(Arg<A>::get(x, v[I])...);
    if constexpr (std::is_base_of_v<Standard_Transient, T>) *out = Ret<opencascade::handle<T>>::to(x, opencascade::handle<T>(p));
    else *out = wrap(x, classOf<T>(), p, [](void* q) { delete static_cast<T*>(q); });
    return true;
  }
};

struct Slot { std::string label; Class* owner; std::vector<Call>* calls; bool isMethod; };

inline Val dispatch(Ctx c, Slot& s, void* self, size_t n, const Val* v, Val* ex) {
  calls()++;
  try {
    Val out = JSValueMakeUndefined(c);
    for (auto& f : *s.calls) if (f(c, self, n, v, &out)) return out;
    std::string got;
    for (size_t i = 0; i < n; i++) { Box* b = boxOf(c, v[i]); got += (i ? ", " : "") + (b ? b->type->name : text(c, v[i])); }
    *ex = error(c, "No match for " + s.label + "(" + got + ")");
  } catch (const Standard_Failure& e) { *ex = error(c, s.label + ": " + e.ExceptionType() + " " + e.what());
  } catch (const std::exception& e) { *ex = error(c, s.label + ": " + e.what()); }
  return JSValueMakeUndefined(c);
}
}  // namespace js
