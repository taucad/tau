// A typed bridge from JavaScriptCore's C API to C++ classes, in which every native object is named by
// how it was made. A call whose name is known gives its earlier answer and touches no geometry. A
// call that is new runs at once, so an error appears where the script made it.
#pragma once
#include "guard.hpp"
#include <JavaScriptCore/JavaScript.h>
#include <Standard_Failure.hxx>
#include <Standard_OutOfMemory.hxx>
#include <Standard_Handle.hxx>
#include <Standard_Transient.hxx>
#include <Standard_Type.hxx>
#include <Precision.hxx>
#include <Geom2d_Curve.hxx>
#include <TopoDS_Shape.hxx>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstring>
#include <functional>
#include <map>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <utility>
#include <vector>

namespace js {
using Ctx = JSContextRef;
using Val = JSValueRef;
template <class T> using Ref = std::shared_ptr<T>;

struct Str { JSStringRef s; Str(const std::string& t) : s(JSStringCreateWithUTF8CString(t.c_str())) {} ~Str() { JSStringRelease(s); } operator JSStringRef() const { return s; } };
inline std::string text(Ctx c, Val v) {
  JSStringRef s = JSValueToStringCopy(c, v, nullptr);
  if (!s) return "?";
  std::string out(JSStringGetMaximumUTF8CStringSize(s), 0);
  out.resize(JSStringGetUTF8CString(s, out.data(), out.size()) - 1);
  JSStringRelease(s);
  return out;
}
inline Val string(Ctx c, const std::string& t) { return JSValueMakeString(c, Str(t)); }
// Made by the script's own `Error`, because one from `JSObjectMakeError` does not know where the script was.
inline Val error(Ctx c, const std::string& t) {
  Val a = string(c, t), made = nullptr, maker = JSObjectGetProperty(c, JSContextGetGlobalObject(c), Str("Error"), nullptr);
  if (JSValueIsObject(c, maker)) made = JSObjectCallAsConstructor(c, const_cast<JSObjectRef>(maker), 1, &a, nullptr);
  return made ? made : JSObjectMakeError(c, 1, &a, nullptr);
}

// ---- names
struct Name {
  uint64_t a = 0x9e3779b97f4a7c15, b = 0xc2b2ae3d27d4eb4f;
  static uint64_t mix(uint64_t x, uint64_t y) { __uint128_t m = static_cast<__uint128_t>(x) * y; return static_cast<uint64_t>(m) ^ static_cast<uint64_t>(m >> 64); }
  Name& add(uint64_t v) { a = mix(a ^ v, 0xa0761d6478bd642f) + b; b = mix(b ^ v, 0xe7037ed1a0b428db) ^ (a << 23 | a >> 41); return *this; }
  Name& add(const Name& n) { return add(n.a).add(n.b); }
  Name& add(const std::string& s) { add(uint64_t(s.size())); for (size_t i = 0; i < s.size(); i += 8) { uint64_t v = 0; memcpy(&v, s.data() + i, std::min<size_t>(8, s.size() - i)); add(v); } return *this; }
  Name& add(double d) { uint64_t v; memcpy(&v, &d, 8); return add(v); }
  bool operator==(const Name& o) const { return a == o.a && b == o.b; }
};
struct NameHash { size_t operator()(const Name& n) const { return n.a; } };

// ---- objects
struct Class; struct Step;
// One native object at one moment. Changing the object gives the script's handle a new state.
struct State {
  Name name; Class* type; Ref<void> value; Ref<Step> made;
  std::weak_ptr<void> lent = {};  // the value that a call has read, so that its answer may share what is in it
};
struct In { enum Kind { Number, Bool, Text, Object, Other } kind = Other; double n = 0; std::string s; Ref<State> o; void* p = nullptr; };
struct Field;
struct Out {
  enum Kind { Nothing, Null, Number, Bool, Text, Object, Record } kind = Nothing;
  double n = 0; std::string s; Ref<void> value; Class* type = nullptr; std::weak_ptr<State> state;
  std::vector<Field> fields;
};
struct Field { std::string first; Out second; };
struct Overload {
  std::vector<bool (*)(const In&)> accepts;
  std::vector<bool> changes;      // which arguments the call writes to
  bool changesSelf = false;
  std::function<void(void*, std::vector<In>&, Out&)> run;
};
struct Class {
  std::string name;
  Class* base = nullptr;
  void* (*up)(void*) = nullptr;
  bool working = false;           // a builder: its result is kept, not the builder
  Ref<void> (*copy)(void*) = nullptr;  // shared by reference in C++, so copied before a change
  bool grows = false;             // a change writes into a shape that others may have by now
  size_t id = 0;
  std::vector<Overload> ctors;
  std::map<std::string, std::vector<Overload>> methods, statics;
  bool is(const Class* want) const { for (const Class* t = this; t; t = t->base) if (t == want) return true; return false; }
};
struct Slot { std::string label; Class* owner; std::vector<Overload>* calls; bool isMethod; };
struct Step {
  Name name; const Overload* call; Class* owner; Ref<State> self; std::vector<In> in; Out out;
  std::weak_ptr<State> selfAfter; std::vector<std::weak_ptr<State>> after;
  double worth = 0;  // microseconds it took for each kilobyte it keeps
  size_t bytes = 0; Ref<std::atomic<size_t>> kept;  // about how many it keeps, and the sum over all that are alive
  Step(Name n, const Overload* c, Class* w, Ref<State> s, std::vector<In> i) : name(n), call(c), owner(w), self(std::move(s)), in(std::move(i)), after(in.size()) {}
  void count(size_t b, const Ref<std::atomic<size_t>>& k) { kept = k; bytes = b; *kept += b; }
  ~Step() { if (kept) *kept -= bytes; }
};
struct Box { Class* type; Ref<State> state; };

template <class T> Class& classOf() { static Class c; return c; }
inline std::map<std::string, Class*>& transients() { static std::map<std::string, Class*> m; return m; }
inline std::vector<Class*>& registry() { static std::vector<Class*> v; return v; }
struct Runtime;
inline Runtime*& runtime() { static thread_local Runtime* r = nullptr; return r; }
inline JSClassRef& instanceClass() { static JSClassRef c; return c; }
inline Box* boxOf(Ctx c, Val v) { return JSValueIsObjectOfClass(c, v, instanceClass()) ? static_cast<Box*>(JSObjectGetPrivate(const_cast<JSObjectRef>(v))) : nullptr; }
inline void* cast(void* p, const Class* have, const Class* want) {
  for (const Class* t = have; t; p = t->up ? t->up(p) : p, t = t->base) if (t == want) return p;
  return nullptr;
}

// What one kind of call came to since somebody asked last, in microseconds.
struct Spent { size_t asked = 0, ran = 0; double took = 0, longest = 0; };
// Counts a call that fails as well.
struct Timed {
  Spent& to; std::chrono::steady_clock::time_point began = std::chrono::steady_clock::now();
  ~Timed() { double took = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - began).count(); to.ran++; to.took += took; to.longest = std::max(to.longest, took); }
};

// ---- the memory of earlier calls
struct Memory {
  // `strong` keeps a call and its results. `weak` finds one that something else still keeps, so an
  // edge remembered from a solid always belongs to the solid the script is given.
  // `stays` says what goes first: how much work a call saves for its room, on top of what was last let go. So what is
  // not asked for again sinks below what is, however dear it was (GreedyDual, Young 1991, with sizes).
  struct Entry { std::weak_ptr<Step> weak; Ref<Step> strong; std::vector<Ref<State>> results; double stays = 0; };
  std::unordered_map<Name, Entry, NameHash> steps;
  double floor = 0;
  Ref<std::atomic<size_t>> kept = std::make_shared<std::atomic<size_t>>(0);
  size_t calls = 0, ran = 0;
  // By the function and the class of what it was asked of: a builder often does all its work in a function that every
  // builder has. Never more than there are of these.
  std::map<std::pair<const Slot*, const Class*>, Spent> spent;

  void collect(Out& o, std::vector<Ref<State>>& to) { if (auto s = o.state.lock()) to.push_back(s); for (auto& f : o.fields) collect(f.second, to); }
  // Ends a run. Forgets every finished builder. An assembly runs one script after another, so how many runs ago a call
  // was made says nothing about whether it is wanted again.
  void finish() { for (auto& [n, e] : steps) for (auto& s : e.results) if (s->type->working) s->value.reset(); }
  // Lets go of what is worth least until about `bytes` are left. The dearest keep a quarter of the room whatever else
  // is alive, because parts that are on screen can fill all of it and would push out what took longest.
  void forget(size_t bytes) {
    if (!bytes) { steps.clear(); floor = 0; return; }
    if (*kept <= bytes) return;
    std::vector<std::pair<double, Entry*>> order;
    for (auto& [n, e] : steps) if (e.strong) order.push_back({e.stays, &e});
    std::sort(order.begin(), order.end(), [](auto& a, auto& b) { return a.first < b.first; });
    size_t end = order.size();
    for (size_t held = 0; end > 0 && (held += order[end - 1].second->strong->bytes) <= bytes / 4; end--) {}
    // What a call was made from lives as long as its answer, so letting go of one can free many or none.
    for (size_t at = 0; at < end && *kept > bytes; at++) { floor = order[at].first; order[at].second->strong.reset(); order[at].second->results.clear(); }
    for (auto i = steps.begin(); i != steps.end();) i = i->second.weak.expired() ? steps.erase(i) : std::next(i);
  }
};
// What a boolean of many shapes gives the script.
struct BatchResult { TopoDS_Shape shape; bool done = false, errors = false; std::string message; };
struct Stopped : std::runtime_error { Stopped() : std::runtime_error("stopped") {} };
// One engine: what it remembers, the script context of the run it is in, and how it is told to stop.
struct Runtime {
  Memory memory;
  std::vector<JSObjectRef> protos;
  bool (*asked)(const void*) = nullptr;
  const void* who = nullptr;
  // A script can catch the error and go on, so it is also written down.
  bool ranShort = false;
  // Nobody waits for this engine any more, and another took its place.
  std::atomic<bool> left = false;
  bool stop() const { return left || (asked && asked(who)); }
};

// The tables of bindings.cpp, and a script's own copy of them.
void declare();
JSObjectRef install(JSGlobalContextRef c, Runtime& r);

// About how many bytes a step takes with what is small in it, and the shapes in some states. Both were measured over
// large models. Counting is the same on every device, and asking the system walks all of memory.
inline constexpr size_t STEP = 750;
size_t bulk(const std::vector<Ref<State>>& made);
inline void perform(Step& s);
inline void* need(const Ref<State>& s) { if (!s->value) { perform(*s->made); } if (!s->value) throw std::runtime_error("lost " + s->type->name); return s->value.get(); }
inline void give(Out& o) { if (auto s = o.state.lock()) if (!s->value) s->value = o.value; o.value.reset(); for (auto& f : o.fields) give(f.second); }
// The value for a call that changes it. A changed object moves on to its next state. If the earlier one is asked for again it is
// remade. But a shape that grows may already be inside another, or stand elsewhere as a moved one, and both would grow with it.
// OpenCascade refuses the first and says nothing of the second. So they keep that shape, and the change is made to one that is
// built again. A copy would be numbered otherwise, and a shape has to come out the same whatever was built before it.
inline Ref<void> take(State& s) {
  Ref<void> value = std::exchange(s.value, nullptr);
  if (!s.type->grows || s.lent.lock() != value) return value;
  perform(*s.made);
  return std::exchange(s.value, value);
}
inline void perform(Step& s) {
  for (auto& a : s.in) if (a.kind == In::Object) need(a.o);
  std::vector<Ref<void>> held(s.in.size());
  auto lend = [](State& o) { if (o.type->grows) o.lent = o.value; };
  for (size_t i = 0; i < s.in.size(); i++) if (s.in[i].kind == In::Object) { held[i] = s.in[i].o->value; if (!s.call->changes[i]) lend(*s.in[i].o); }
  for (size_t i = 0; i < s.in.size(); i++) if (s.in[i].kind == In::Object && s.call->changes[i]) held[i] = take(*s.in[i].o);
  Ref<void> self; void* p = nullptr;
  if (s.self) {
    p = need(s.self);
    if (!s.call->changesSelf) { self = s.self->value; lend(*s.self); }
    else self = s.self->type->copy ? s.self->type->copy(p) : take(*s.self);
    p = cast(self.get(), s.self->type, s.owner);
  }
  for (size_t i = 0; i < s.in.size(); i++) if (held[i]) s.in[i].p = held[i].get();
  // OpenCascade visits shapes in the order of these numbers. Starting them from the call's name makes
  // the same call give the same shape whatever was built before it, and on however many threads.
  Standard_Transient::NextOrder() = Standard_Transient::NextShapeOrder() = static_cast<uint32_t>(s.name.a);
  Out fresh;
  try { guarded([&] { s.call->run(p, s.in, fresh); }); }
  catch (const Fault&) { new std::vector<Ref<void>>(held); new Ref<void>(self); throw; }
  if (auto a = s.selfAfter.lock()) a->value = self;
  for (size_t i = 0; i < s.after.size(); i++) if (auto a = s.after[i].lock()) a->value = held[i];
  // On the first run the answer is new; later it only refills what was let go.
  if (s.out.kind == Out::Nothing) s.out = std::move(fresh);
  else {
    std::function<void(Out&, Out&)> fill = [&](Out& to, Out& from) { to.value = from.value; for (size_t i = 0; i < to.fields.size(); i++) fill(to.fields[i].second, from.fields[i].second); };
    fill(s.out, fresh); give(s.out);
  }
}

template <class E> std::vector<std::pair<const char*, E>>& names();  // enums are strings in JavaScript

template <class A, class = void> struct Arg {
  using T = std::remove_cv_t<std::remove_reference_t<A>>;
  static bool ok(const In& v) { return v.kind == In::Object && v.o->type->is(&classOf<T>()); }
  static T& get(In& v) { return *static_cast<T*>(cast(v.p, v.o->type, &classOf<T>())); }
};
template <class A> struct Arg<A, std::enable_if_t<std::is_arithmetic_v<A> && !std::is_same_v<A, bool>>> {
  static bool ok(const In& v) { return v.kind == In::Number; }
  static A get(In& v) { return static_cast<A>(v.n); }
};
template <> struct Arg<bool> { static bool ok(const In& v) { return v.kind == In::Bool; } static bool get(In& v) { return v.n != 0; } };
template <class A> struct Arg<A, std::enable_if_t<std::is_enum_v<A>>> {
  static bool ok(const In& v) { return v.kind == In::Text; }
  static A get(In& v) { for (auto& [n, e] : names<A>()) if (v.s == n) return e; throw std::runtime_error("unknown option " + v.s); }
};
template <class T> struct Arg<opencascade::handle<T>> {
  static bool ok(const In& v) { return Arg<T&>::ok(v); }
  static opencascade::handle<T> get(In& v) { return opencascade::handle<T>(&Arg<T&>::get(v)); }
};

inline Ref<void> hold(Standard_Transient* p) { p->IncrementRefCounter(); return Ref<void>(p, [](void* q) { auto* t = static_cast<Standard_Transient*>(q); if (t->DecrementRefCounter() == 0) t->Delete(); }); }
using Curves2d = std::pair<opencascade::handle<Geom2d_Curve>, opencascade::handle<Geom2d_Curve>>;
template <class R> struct Ret { static void to(Out& o, const R& r) {
  if constexpr (std::is_same_v<R, bool>) { o.kind = Out::Bool; o.n = r; }
  else if constexpr (std::is_arithmetic_v<R>) { o.kind = Out::Number; o.n = static_cast<double>(r); }
  else if constexpr (std::is_enum_v<R>) { o.kind = Out::Text; for (auto& [n, e] : names<R>()) if (e == r) o.s = n; }
  else if constexpr (std::is_same_v<R, std::string>) { o.kind = Out::Text; o.s = r; }
  else if constexpr (std::is_same_v<R, std::vector<double>>) { static const char* keys[] = {"UMin", "UMax", "VMin", "VMax"}; o.kind = Out::Record; for (size_t i = 0; i < r.size(); i++) { Out f; f.kind = Out::Number; f.n = r[i]; o.fields.push_back(Field{keys[i], std::move(f)}); } }
  else { o.kind = Out::Object; o.type = &classOf<R>(); o.value = std::make_shared<R>(r); }
} };
template <class T> struct Ret<opencascade::handle<T>> { static void to(Out& o, const opencascade::handle<T>& h) {
  if (h.IsNull()) { o.kind = Out::Null; return; }
  // OCCT's reference-counted classes are single-inheritance, so the address is the object.
  auto found = transients().find(h->DynamicType()->Name());
  o.kind = Out::Object; o.type = found == transients().end() ? &classOf<T>() : found->second; o.value = hold(h.get());
} };
template <> struct Ret<Curves2d> { static void to(Out& o, const Curves2d& r) {
  o.kind = Out::Record; o.fields.resize(2); o.fields[0].first = "Curve1"; o.fields[1].first = "Curve2";
  Ret<opencascade::handle<Geom2d_Curve>>::to(o.fields[0].second, r.first); Ret<opencascade::handle<Geom2d_Curve>>::to(o.fields[1].second, r.second);
} };

template <class F> struct Fn : Fn<decltype(&F::operator())> {};
template <class L, class R, class... A> struct Fn<R (L::*)(A...) const> { using Args = std::tuple<A...>; };
// The bindings say `const` for what a call only reads. The compiler checks that against OpenCascade.
template <class A> constexpr bool writes = std::is_lvalue_reference_v<A> && !std::is_const_v<std::remove_reference_t<A>>;

template <class Args, size_t Skip, class F, size_t... I> Overload overload(F f, std::index_sequence<I...>) {
  Overload o; o.accepts = {&Arg<std::tuple_element_t<I + Skip, Args>>::ok...}; o.changes = {writes<std::tuple_element_t<I + Skip, Args>>...};
  if constexpr (Skip) o.changesSelf = writes<std::tuple_element_t<0, Args>>;
  o.run = [f](void* self, std::vector<In>& v, Out& out) {
    (void)self; (void)v;
    auto run = [&]() -> decltype(auto) {
      if constexpr (Skip) return f(*static_cast<std::remove_reference_t<std::tuple_element_t<0, Args>>*>(self), Arg<std::tuple_element_t<I + Skip, Args>>::get(v[I])...);
      else return f(Arg<std::tuple_element_t<I + Skip, Args>>::get(v[I])...);
    };
    using R = std::decay_t<decltype(run())>;
    if constexpr (std::is_void_v<R>) run(); else Ret<R>::to(out, run());
  };
  return o;
}
template <size_t Skip, class F> Overload call(F f) { using Args = typename Fn<F>::Args; return overload<Args, Skip>(f, std::make_index_sequence<std::tuple_size_v<Args> - Skip>{}); }

template <class T> struct Def {
  Class& c = classOf<T>();
  Def() = default;  // to add to a class that is already declared
  explicit Def(const char* name) { c.name = name; c.id = registry().size(); registry().push_back(&c); if constexpr (std::is_base_of_v<Standard_Transient, T>) transients()[name] = &c; }
  template <class B> Def& base() { Class& b = classOf<B>(); c.base = &b; c.working = b.working; c.copy = b.copy; c.up = [](void* p) -> void* { return static_cast<B*>(static_cast<T*>(p)); }; return *this; }
  Def& grows() { c.grows = true; return *this; }
  Def& working() { c.working = true; return *this; }
  template <class... A> Def& ctor() { c.ctors.push_back(make<A...>(std::index_sequence_for<A...>{})); return *this; }
  template <class F> Def& m(const char* n, F f) { c.methods[n].push_back(call<1>(f)); return *this; }
  template <class F> Def& s(const char* n, F f) { c.statics[n].push_back(call<0>(f)); return *this; }
 private:
  template <class... A, size_t... I> static Overload make(std::index_sequence<I...>) {
    Overload o; o.accepts = {&Arg<A>::ok...}; o.changes = std::vector<bool>(sizeof...(A), false);
    o.run = [](void*, std::vector<In>& v, Out& out) {
      (void)v; out.kind = Out::Object; out.type = &classOf<T>();
      if constexpr (std::is_base_of_v<Standard_Transient, T>) out.value = hold(new T(Arg<A>::get(v[I])...));
      else out.value = Ref<void>(new T(Arg<A>::get(v[I])...), [](void* q) { delete static_cast<T*>(q); });
    };
    return o;
  }
};

// ---- a call from the script
inline Val give(Ctx c, Class* t, Ref<State> s) { JSObjectRef o = JSObjectMake(c, instanceClass(), new Box{t, std::move(s)}); JSObjectSetPrototype(c, o, runtime()->protos[t->id]); return o; }
inline void name(Out& o, const Ref<Step>& s, int& n, std::vector<Ref<State>>& keep) {
  if (o.kind == Out::Object) { Name k = s->name; auto t = std::make_shared<State>(State{k.add(uint64_t(n++)), o.type, std::move(o.value), s}); o.value.reset(); o.state = t; keep.push_back(t); }
  for (auto& f : o.fields) name(f.second, s, n, keep);
}
inline Val show(Ctx c, Out& o, const Ref<Step>& s, int& n) {
  switch (o.kind) {
    case Out::Null: return JSValueMakeNull(c);
    case Out::Number: return JSValueMakeNumber(c, o.n);
    case Out::Bool: return JSValueMakeBoolean(c, o.n != 0);
    case Out::Text: return string(c, o.s);
    case Out::Object: { auto t = o.state.lock(); Name k = s->name; k.add(uint64_t(n++)); if (!t) { t = std::make_shared<State>(State{k, o.type, nullptr, s}); o.state = t; } return give(c, o.type, t); }
    case Out::Record: { JSObjectRef r = JSObjectMake(c, nullptr, nullptr); for (auto& f : o.fields) JSObjectSetProperty(c, r, Str(f.first), show(c, f.second, s, n), 0, nullptr); return r; }
    default: return JSValueMakeUndefined(c);
  }
}
inline Val dispatch(Ctx c, Slot& slot, Box* self, size_t n, const Val* v, Val* ex) {
  Memory& m = runtime()->memory; m.calls++;
  Spent& spent = m.spent[{&slot, self ? self->state->type : nullptr}]; spent.asked++;
  try {
    if (runtime()->stop()) throw Stopped();
    std::vector<In> in(n); std::vector<Box*> boxes(n);
    for (size_t i = 0; i < n; i++) {
      In& a = in[i];
      switch (JSValueGetType(c, v[i])) {
        case kJSTypeNumber: a.kind = In::Number; a.n = JSValueToNumber(c, v[i], nullptr); break;
        case kJSTypeBoolean: a.kind = In::Bool; a.n = JSValueToBoolean(c, v[i]); break;
        case kJSTypeString: a.kind = In::Text; a.s = text(c, v[i]); break;
        default: if (Box* b = boxOf(c, v[i]); b && b->state) { a.kind = In::Object; a.o = b->state; boxes[i] = b; }
      }
    }
    size_t which = 0; const Overload* call = nullptr;
    for (auto& f : *slot.calls) {
      bool ok = f.accepts.size() == n; for (size_t i = 0; ok && i < n; i++) ok = f.accepts[i](in[i]);
      if (ok) { call = &f; break; } which++;
    }
    if (!call) {
      std::string got; for (size_t i = 0; i < n; i++) got += (i ? ", " : "") + (boxes[i] ? boxes[i]->state->type->name : text(c, v[i]));
      *ex = error(c, "No match for " + slot.label + "(" + got + ")"); return JSValueMakeUndefined(c);
    }
    Name k; k.add(slot.label).add(uint64_t(which)); if (self) k.add(self->state->name);
    for (auto& a : in) { k.add(uint64_t(a.kind)); if (a.kind == In::Object) k.add(a.o->name); else if (a.kind == In::Text) k.add(a.s); else k.add(a.n); }
    auto at = m.steps.find(k);
    Ref<Step> step = at == m.steps.end() ? nullptr : at->second.weak.lock();
    std::vector<Ref<State>> keep;
    Ref<State> selfAfter; std::vector<Ref<State>> after(n);
    if (step) { selfAfter = step->selfAfter.lock(); for (size_t i = 0; i < n; i++) after[i] = step->after[i].lock(); }
    if (!step) step = std::make_shared<Step>(k, call, slot.owner, self ? self->state : nullptr, in);
    bool known = at != m.steps.end() && !at->second.weak.expired();
    // The states this call leaves behind.
    auto next = [&](Class* t, uint64_t tag) { Name q = k; return std::make_shared<State>(State{q.add(~tag), t, nullptr, step}); };
    if (call->changesSelf) { if (!selfAfter) step->selfAfter = selfAfter = next(self->state->type, 0); keep.push_back(selfAfter); }
    for (size_t i = 0; i < n; i++) if (call->changes[i]) { if (!after[i]) step->after[i] = after[i] = next(in[i].o->type, i + 1); keep.push_back(after[i]); }
    int made = 0;
    if (!known) {
      auto began = std::chrono::steady_clock::now();
      { Timed timed{spent}; perform(*step); }
      m.ran++; name(step->out, step, made, keep);
      double took = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - began).count();
      // Counting a shape takes time too, so only of those that took more.
      step->count(STEP + (took > 1'000 ? bulk(keep) : 0), m.kept);
      step->worth = took * 1'024 / static_cast<double>(step->bytes);
    }
    made = 0;
    Val out = show(c, step->out, step, made);
    Memory::Entry& e = m.steps[k]; e.stays = m.floor + step->worth;
    if (!e.strong) { e.weak = step; e.strong = step; if (known) m.collect(step->out, keep); e.results = keep; }
    if (selfAfter) self->state = selfAfter;
    for (size_t i = 0; i < n; i++) if (after[i]) boxes[i]->state = after[i];
    return out;
  } catch (const Standard_OutOfMemory&) { runtime()->ranShort = true; *ex = error(c, "Out of memory");
  } catch (const std::bad_alloc&) { runtime()->ranShort = true; *ex = error(c, "Out of memory");
  } catch (const Standard_Failure& e) { *ex = error(c, slot.label + ": " + e.ExceptionType() + " " + e.what());
  } catch (const std::exception& e) { *ex = error(c, slot.label + ": " + e.what()); }
  return JSValueMakeUndefined(c);
}
}  // namespace js
