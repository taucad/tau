// MuJoCo ends the program when it finds a mistake, unless its handler never returns. So every call into it that can
// find one runs inside `guarded`, and the handler jumps back there. What the call had made by then is not freed.
#include "solver.h"

#include <algorithm>
#include <cmath>
#include <csetjmp>
#include <cstdio>
#include <exception>
#include <string>
#include <vector>

#include <mujoco/mujoco.h>

// MuJoCo's own sums, from `engine_core_util.h`. They are not in its public headers, and the library is linked whole.
extern "C" {
int mj_tendonCable(const mjModel*, const mjData*, int, mjtNum*, mjtNum*, mjtNum*, mjtNum*, mjtNum*);
void mj_tendonSpringDamper(const mjModel*, const mjData*, int, mjtNum*, mjtNum*);
}

namespace {
thread_local jmp_buf* landing = nullptr;
thread_local char said[1200] = "";

void heard(const mjLogMessage* message) {
  // Warnings are counted in the data and read there. Nothing is written to a file.
  if (message->level != mjLOG_ERROR) return;
  std::snprintf(said, sizeof said, "%s", message->subject);
  if (jmp_buf* to = landing) { landing = nullptr; longjmp(*to, 1); }
}

// Nothing with a destructor may live inside `call` while MuJoCo runs: a jump would skip it.
template <class F> bool guarded(F&& call) {
  static const bool once = (mju_setLogHandler(heard), true);
  (void)once;
  jmp_buf here;
  jmp_buf* const outer = landing;
  if (setjmp(here)) { landing = outer; return false; }
  landing = &here;
  try {
    call();
  } catch (const std::exception& error) {
    std::snprintf(said, sizeof said, "%s", error.what());
    landing = outer;
    return false;
  } catch (...) {
    std::snprintf(said, sizeof said, "The solver could not do this");
    landing = outer;
    return false;
  }
  landing = outer;
  return true;
}

constexpr int kState = mjSTATE_INTEGRATION;
}

// What a hand on something soft has built up beyond its spring, and the point that it has.
struct Grip {
  double grown[3] = {0, 0, 0};
  int32_t soft = -1, point = 0;
};

struct Solver {
  mjModel* model = nullptr;
  mjData* data = nullptr;
  double hand = 0;
  Grip grip;
  // When something last moved.
  double moved = 0;
  bool broken = false;
  // Only while an account is kept.
  bool counted = false;
  SolverAccount account = {};
  std::vector<mjtNum> before, mean, force, shape;
  // The same model once more, to work out what the run itself leaves for its next step. Only for what yields.
  mjData* aside = nullptr;
  std::vector<char> led;
};

namespace {
// A body to push and the point on it, for a hand on a body or on a point of a soft one.
int held(const mjModel* m, const mjData* d, const SolverHand& hand, double at[3]) {
  if (hand.soft < 0) {
    if (hand.body <= 0 || hand.body >= m->nbody) return -1;
    mju_mulMatVec3(at, d->xmat + 9 * hand.body, hand.at);
    mju_addTo3(at, d->xpos + 3 * hand.body);
    return hand.body;
  }
  if (hand.soft >= m->nflex || hand.point < 0 || hand.point >= m->flex_vertnum[hand.soft]) return -1;
  const int vertex = m->flex_vertadr[hand.soft] + hand.point;
  mju_copy3(at, d->flexvert_xpos + 3 * vertex);
  if (!m->flex_interp[hand.soft]) return m->flex_vertbodyid[vertex];
  // The points of such a body follow a few nodes. The nearest is pushed.
  int best = -1;
  double nearest = mjMAXVAL;
  for (int i = 0; i < m->flex_nodenum[hand.soft]; i++) {
    const int body = m->flex_nodebodyid[m->flex_nodeadr[hand.soft] + i];
    const double away = mju_dist3(d->xpos + 3 * body, at);
    if (m->body_invweight0[2 * body] > 0 && away < nearest) { nearest = away; best = body; }
  }
  if (best >= 0) mju_copy3(at, d->xpos + 3 * best);
  return best;
}

// Faster than this, in metres per second, something soft is no longer bent but free.
constexpr double kFree = 0.3;

void pushed(const mjModel* m, mjData* d, const SolverHand* hand, Grip* grip, double* force) {
  mju_zero(d->qfrc_applied, m->nv);
  *force = 0;
  if (!hand || hand->soft < 0 || hand->soft != grip->soft || hand->point != grip->point) {
    *grip = {{0, 0, 0}, hand ? hand->soft : -1, hand ? hand->point : 0};
  }
  if (!hand) return;
  double at[3];
  const int body = held(m, d, *hand, at);
  if (body < 0) return;
  const double light = m->body_invweight0[2 * body], dt = m->opt.timestep;
  if (!(light > 0)) return;
  // A spring stiffer than this would shake a thing this light instead of moving it.
  const double stiff = std::min(hand->stiffness, 0.1 / (light * dt * dt));
  const double damped = 2 * std::sqrt(stiff / light);
  double speed[6], way[3], none[3] = {0, 0, 0}, arm[3], turned[3];
  mj_objectVelocity(m, d, mjOBJ_XBODY, body, speed, 0);
  mju_sub3(arm, at, d->xpos + 3 * body);
  mju_cross(turned, speed, arm);
  for (int i = 0; i < 3; i++) way[i] = stiff * (hand->to[i] - at[i]) - damped * (speed[3 + i] + turned[i]);
  if (hand->soft >= 0) {
    // One node is so light that its spring is weak. What is left to go adds up instead, until the soft part follows. A node
    // that hangs on nothing begins to swing at `edge`, and this stays well under it.
    const double edge = damped * light * stiff;
    for (int i = 0; i < 3; i++) grip->grown[i] += 0.3 * edge * (hand->to[i] - at[i]) * dt;
    // What comes free, or has got there, would be thrown by what has added up.
    double gone[3] = {speed[3], speed[4], speed[5]}, left[3];
    mju_sub3(left, hand->to, at);
    if (mju_dot3(gone, grip->grown) > kFree * mju_norm3(grip->grown) || mju_dot3(left, grip->grown) < 0) mju_scl3(grip->grown, grip->grown, 0.7);
    const double much = mju_norm3(grip->grown);
    if (much > hand->most) mju_scl3(grip->grown, grip->grown, hand->most / much);
    mju_addTo3(way, grip->grown);
  }
  const double strength = mju_norm3(way);
  if (strength > hand->most) mju_scl3(way, way, hand->most / strength);
  *force = std::min(strength, hand->most);
  mj_applyFT(m, d, way, none, at, body, d->qfrc_applied);
}

// How fast a floating body goes from one place to another in one step: along the axes of the world, and about its own.
void speed_between(const mjModel* m, const double* from, const double* to, double speed[6]) {
  mju_sub3(speed, to, from);
  mju_subQuat(speed + 3, to + 3, from + 3);
  mju_scl(speed, speed, 1 / m->opt.timestep, 6);
}

// Puts a body that goes its own way where it is now, at the speed at which it came, and pushes it so that it is at its next
// place after the step. The solver has to know that it speeds up, or what lies on it would lag behind.
void lead(const mjModel* m, mjData* d, int body, const double* before, const double* now, const double* next) {
  const int joint = m->body_jntadr[body], at = m->jnt_dofadr[joint];
  double speed[6];
  mju_copy(d->qpos + m->jnt_qposadr[joint], now, 7);
  speed_between(m, before, now, d->qvel + at);
  if (!next) return;
  speed_between(m, now, next, speed);
  for (int i = 0; i < 6; i++) {
    const double weighs = i < 3 ? m->body_mass[body] : m->body_inertia[3 * body + i - 3];
    d->qfrc_applied[at + i] = weighs * (speed[i] - d->qvel[at + i]) / m->opt.timestep;
  }
}

// What a step has brought in and lost: each force times the way it went, which is the mean of the speeds before and after. With
// that mean, what the speeds gain is exactly the sum, whatever the solver did.
void counts(Solver* s) {
  const mjModel* m = s->model;
  mjData* d = s->data;
  const double dt = m->opt.timestep;
  SolverAccount& to = s->account;
  // What the speeds gained shows the force that there was in truth. The solver damps with the speed after the step.
  for (int i = 0; i < m->nv; i++) s->mean[i] = (d->qvel[i] - s->before[i]) / dt;
  mj_mulM(m, d, s->force.data(), s->mean.data());
  for (int i = 0; i < m->nv; i++) {
    const double way = dt * (d->qvel[i] + s->before[i]) / 2, held = d->qfrc_constraint[i] + d->qfrc_adhesion[i];
    if (s->led[i]) { to.led -= way * held; to.lost -= way * held; continue; }
    to.hand += way * d->qfrc_applied[i];
    to.pulls += way * d->qfrc_actuator[i];
    to.lost -= way * (d->qfrc_damper[i] + d->qfrc_adhesion[i] + s->force[i] - d->qfrc_smooth[i]);
  }
}

// What springs held in a shape that they have since given up. It is worked out at the place after the step, where they gave.
void gives(Solver* s) {
  const mjModel* m = s->model;
  mjData* a = s->aside;
  mju_copy(a->qpos, s->data->qpos, m->nq);
  mj_kinematics(m, a);
  mj_comPos(m, a);
  mj_flex(m, a);
  mj_tendon(m, a);
  mju_copy(a->plastic, s->shape.data(), m->nplastic);
  mj_energyPos(m, a);
  const double held = a->energy[0];
  mju_copy(a->plastic, s->data->plastic, m->nplastic);
  mj_energyPos(m, a);
  s->account.yielded += held - a->energy[0];
}

// What a model holds: worked out on a copy, so that the run goes on as if nobody had asked.
double holds(const Solver* s) {
  const mjModel* m = s->model;
  mjData* d = mj_copyData(nullptr, m, s->data);
  if (!d) return NAN;
  mj_fwdPosition(m, d);
  mj_energyPos(m, d);
  double sum = d->energy[0];
  for (int i = 1; i < m->nbody; i++) {
    if (!m->body_dofnum[i] || !s->led[m->body_dofadr[i]]) continue;
    sum += m->body_mass[i] * mju_dot3(m->opt.gravity, d->xipos + 3 * i);
  }
  std::vector<mjtNum> speed(d->qvel, d->qvel + m->nv), push(m->nv);
  for (int i = 0; i < m->nv; i++) if (s->led[i]) speed[i] = 0;
  mj_mulM(m, d, push.data(), speed.data());
  sum += mju_dot(speed.data(), push.data(), m->nv) / 2;
  mj_deleteData(d);
  return sum;
}

// The places as they are now. A step leaves those from its beginning.
void placed(const mjModel* m, mjData* d) {
  mj_kinematics(m, d);
  mj_comPos(m, d);
  mj_flex(m, d);
  mj_tendon(m, d);
}

// What a tendon pulls with at its beginning: what pulls it, its spring, and its limit. Not less than nothing.
double tension(const mjModel* m, const mjData* d, int tendon) {
  double sum = 0, spring = 0, damper = 0, cable = 0;
  for (int a = 0; a < m->nactuator; a++) {
    if (m->actuator_trntype[a] != mjTRN_TENDON || m->actuator_trnid[2 * a] != tendon) continue;
    const int out = m->actuator_outadr[a];
    sum -= d->actuator_force[out] * m->actuator_gear[6 * out];
  }
  if (mj_tendonCable(m, d, tendon, &cable, nullptr, nullptr, nullptr, nullptr)) {
    sum -= cable;
  } else {
    mj_tendonSpringDamper(m, d, tendon, &spring, &damper);
    sum -= spring + damper;
  }
  for (int i = 0; i < d->nefc; i++) {
    if (d->efc_type[i] != mjCNSTR_LIMIT_TENDON || d->efc_id[i] != tendon) continue;
    const double* range = m->tendon_range + 2 * tendon;
    if (d->ten_length[tendon] > (range[0] + range[1]) / 2) sum += d->efc_force[i];
  }
  return std::max(sum, 0.0);
}

// Slower than this is rest: a millimetre a second, or a turn in ten minutes.
bool moving(const mjModel* m, const mjData* d) {
  double speed[6];
  for (int i = 1; i < m->nbody; i++) {
    if (!m->body_dofnum[i] && !m->body_weldid[i]) continue;
    mj_objectVelocity(m, d, mjOBJ_BODY, i, speed, 0);
    if (mju_norm3(speed) > 0.01 || mju_norm3(speed + 3) > 0.001) return true;
  }
  return false;
}

SolverHealth looked(const mjModel* m, const mjData* d) {
  auto told = [&](int which) { return d->warning[which].number > 0; };
  if (told(mjWARN_BADQPOS)) {
    int at = d->warning[mjWARN_BADQPOS].lastinfo, body = 0;
    for (int j = 0; j < m->njnt && m->jnt_qposadr[j] <= at; j++) body = m->jnt_bodyid[j];
    return {1, body, d->time};
  }
  for (int which : {int(mjWARN_BADQVEL), int(mjWARN_BADQACC)}) {
    const int at = d->warning[which].lastinfo;
    if (told(which)) return {1, at >= 0 && at < m->nv ? m->dof_bodyid[at] : 0, d->time};
  }
  if (told(mjWARN_CONTACTFULL) || told(mjWARN_CNSTRFULL)) return {2, 0, d->time};
  return {0, 0, d->time};
}
}

extern "C" {
const char* solver_said(void) { return said; }

Solver* solver_new(const char* text, size_t length, const SolverFile* files, size_t count) {
  said[0] = 0;
  auto* solver = new (std::nothrow) Solver;
  if (!solver) return nullptr;
  mjVFS store;
  bool listed = false;
  const bool fine = guarded([&] {
    mj_defaultVFS(&store);
    listed = true;
    char why[1000] = "";
    bool kept = mj_addBufferVFS(&store, "world.xml", text, int(length)) == 0;
    for (size_t i = 0; i < count; i++) kept = kept && mj_addBufferVFS(&store, files[i].name, files[i].bytes, int(files[i].length)) == 0;
    if (!kept) { std::snprintf(said, sizeof said, "Two files have the same name"); return; }
    solver->model = mj_loadXML("world.xml", &store, why, sizeof why);
    if (!solver->model) { std::snprintf(said, sizeof said, "%s", why); return; }
    // Otherwise it would start again from the beginning on its own, and nobody would know.
    solver->model->opt.disableflags |= mjDSBL_AUTORESET;
    solver->data = mj_makeData(solver->model);
    if (!solver->data) { std::snprintf(said, sizeof said, "There is not enough memory for it"); return; }
    mj_forward(solver->model, solver->data);
  });
  if (listed) guarded([&] { mj_deleteVFS(&store); });
  if (fine && solver->data) return solver;
  solver_free(solver);
  return nullptr;
}

void solver_free(Solver* solver) {
  if (!solver) return;
  guarded([&] { mj_deleteData(solver->data); });
  guarded([&] { mj_deleteData(solver->aside); });
  guarded([&] { mj_deleteModel(solver->model); });
  delete solver;
}

SolverSizes solver_sizes(const Solver* s) {
  const mjModel* m = s->model;
  // The careful contact of a sheet that crumples remembers more between steps than a state holds.
  bool exact = !(m->opt.enableflags & mjENBL_IPC);
  for (int i = 0; i < m->nflex; i++) exact = exact && !m->flex_ipc[i];
  return {int32_t(m->nbody), int32_t(m->nflex), int32_t(m->nflexvert), int32_t(m->nactuator), int32_t(m->neq),
          int32_t(m->ntendon),
          int32_t(mj_stateSize(m, kState)) + 1, m->opt.timestep, exact};
}

const char* solver_name(const Solver* s, int32_t kind, int32_t index) {
  constexpr int kinds[] = {mjOBJ_BODY, mjOBJ_FLEX, mjOBJ_ACTUATOR, mjOBJ_EQUALITY, mjOBJ_TENDON};
  return mj_id2name(s->model, kinds[kind], index);
}

void solver_soft(const Solver* s, int32_t soft, int32_t* first, int32_t* count) {
  *first = s->model->flex_vertadr[soft];
  *count = s->model->flex_vertnum[soft];
}

bool solver_can_lead(const Solver* s, int32_t body) {
  const mjModel* m = s->model;
  return body > 0 && body < m->nbody && m->body_jntnum[body] == 1 && m->jnt_type[m->body_jntadr[body]] == mjJNT_FREE;
}

double solver_time(const Solver* s) { return s->data->time; }

bool solver_open_account(Solver* s) {
  return guarded([&] {
    const size_t many = s->model->nv;
    s->before.assign(many, 0);
    s->mean.assign(many, 0);
    s->force.assign(many, 0);
    s->led.assign(many, 0);
    s->account = {};
    if (s->model->nplastic && !s->aside) {
      s->shape.assign(s->model->nplastic, 0);
      s->aside = mj_copyData(nullptr, s->model, s->data);
    }
    s->counted = true;
  });
}

bool solver_account(const Solver* s, SolverAccount* to) {
  if (!s->counted) return false;
  return guarded([&] {
    *to = s->account;
    to->kept = holds(s);
  });
}

SolverHealth solver_step(Solver* s, int32_t steps, const SolverHand* hand, const int32_t* led, int32_t count, const double* places) {
  if (s->broken) return {3, 0, s->data->time};
  volatile bool fine = true;
  SolverHealth health = {0, 0, 0};
  const bool ran = guarded([&] {
    const int all = 7 * count;
    for (int32_t j = 0; s->counted && j < count; j++) std::fill_n(s->led.begin() + s->model->body_dofadr[led[j]], 6, char(1));
    const double* now = places + all;
    for (int32_t i = 0; i < steps; i++, now += all) {
      pushed(s->model, s->data, hand, &s->grip, &s->hand);
      for (int32_t j = 0, at = 0; j < count; j++, at += 7) lead(s->model, s->data, led[j], now + at - all, now + at, now + at + all);
      if (s->counted) mju_copy(s->before.data(), s->data->qvel, s->model->nv);
      if (s->aside) mju_copy(s->shape.data(), s->data->plastic, s->model->nplastic);
      mj_step(s->model, s->data);
      if (s->counted) counts(s);
      if (s->aside) gives(s);
      health = looked(s->model, s->data);
      if (health.kind) { fine = false; return; }
      if (moving(s->model, s->data)) s->moved = s->data->time;
    }
    for (int32_t j = 0, at = 0; j < count; j++, at += 7) lead(s->model, s->data, led[j], now + at - all, now + at, nullptr);
    placed(s->model, s->data);
  });
  if (!ran) health = {3, 0, s->data->time};
  s->broken = !ran || !fine;
  return health;
}

void solver_pull(Solver* s, int32_t pull, double amount) { s->data->ctrl[s->model->actuator_ctrladr[pull]] = amount; }
void solver_fall(Solver* s, const double* gravity) { mju_copy3(s->model->opt.gravity, gravity); }
bool solver_held(const Solver* s, int32_t constraint) { return s->data->eq_active[constraint]; }
void solver_hold(Solver* s, int32_t constraint, bool held) { s->data->eq_active[constraint] = held; }

void solver_frame(const Solver* s, double* time, double* still, double* places, double* points, double* pulls, SolverStrain* ties,
                  SolverTendon* tendons, double* hand) {
  const mjModel* m = s->model;
  const mjData* d = s->data;
  *time = d->time;
  *still = std::max(d->time - s->moved, 0.0);
  *hand = s->hand;
  for (int i = 0; i < m->nbody; i++) {
    mju_copy3(places + 7 * i, d->xpos + 3 * i);
    mju_copy4(places + 7 * i + 3, d->xquat + 4 * i);
  }
  mju_copy(points, d->flexvert_xpos, 3 * m->nflexvert);
  for (int i = 0; i < m->nactuator; i++) pulls[i] = d->actuator_force[m->actuator_outadr[i]];
  for (int i = 0; i < m->neq; i++) {
    ties[i] = {};
    if (m->eq_type[i] != mjEQ_CONNECT && m->eq_type[i] != mjEQ_WELD) continue;
    const int one = m->eq_obj1id[i];
    if (m->eq_objtype[i] == mjOBJ_SITE) {
      mju_copy3(ties[i].at, d->site_xpos + 3 * one);
    } else {
      // A weld keeps the place in the other body first.
      mju_mulMatVec3(ties[i].at, d->xmat + 9 * one, m->eq_data + mjNEQDATA * i + (m->eq_type[i] == mjEQ_WELD ? 3 : 0));
      mju_addTo3(ties[i].at, d->xpos + 3 * one);
    }
  }
  int row = 0;
  for (int i = 0; i < d->nefc; i++) {
    row = i && d->efc_type[i] == d->efc_type[i - 1] && d->efc_id[i] == d->efc_id[i - 1] ? row + 1 : 0;
    const int tie = d->efc_id[i];
    if (d->efc_type[i] != mjCNSTR_EQUALITY || tie < 0 || tie >= m->neq || row >= 6) continue;
    // Three rows of force, then three of torque.
    (row < 3 ? ties[tie].force : ties[tie].torque)[row % 3] = d->efc_force[i];
  }
  size_t first = 0;
  for (int i = 0; i < m->ntendon; i++) {
    tendons[i] = {d->ten_length[i], tension(m, d, i), first, size_t(d->ten_wrapnum[i])};
    first += tendons[i].points;
  }
}

int32_t solver_path(const Solver* s) {
  int32_t sum = 0;
  for (int i = 0; i < s->model->ntendon; i++) sum += s->data->ten_wrapnum[i];
  return sum;
}

void solver_paths(const Solver* s, double* points) {
  for (int i = 0; i < s->model->ntendon; i++) {
    const int first = s->data->ten_wrapadr[i];
    for (int at = first; at < first + s->data->ten_wrapnum[i]; at++, points += 3) {
      // Where a pulley divides the tendon, MuJoCo writes the point 0, 0, 0 and names it -2.
      if (s->data->wrap_obj[at] == -2) {
        points[0] = points[1] = points[2] = INFINITY;
      } else {
        mju_copy3(points, s->data->wrap_xpos + 3 * at);
      }
    }
  }
}

void solver_save(const Solver* s, double* state) {
  mj_getState(s->model, s->data, state, kState);
  state[mj_stateSize(s->model, kState)] = s->moved;
}

bool solver_restore(Solver* s, const double* state) {
  s->hand = 0;
  s->grip = {};
  s->moved = state[mj_stateSize(s->model, kState)];
  const bool fine = guarded([&] {
    mj_resetData(s->model, s->data);
    mj_setState(s->model, s->data, state, kState);
    mj_forward(s->model, s->data);
  });
  s->broken = !fine;
  return fine;
}
}
