// What MFEM does on a phone: the wall bracket that our own engine solved in its trial, rubber that bends and stretches
// far, and a loop antenna. Each is compared with a known value, and the program fails when one leaves its band.
//
// Usage: trial [bracket [order] [cubes to a millimetre] | rubber | loop | refused]   (without a word: all of them)

#include <mfem.hpp>

#include <chrono>
#include <complex>
#include <cstdio>
#include <sys/resource.h>

using namespace mfem;
using Clock = std::chrono::steady_clock;

namespace
{
double since(Clock::time_point start) { return std::chrono::duration<double>(Clock::now() - start).count(); }

double megabytes()
{
   rusage use{};
   getrusage(RUSAGE_SELF, &use);
#ifdef __APPLE__
   return use.ru_maxrss / 1e6;
#else
   return use.ru_maxrss / 1e3;
#endif
}

bool good = true;

void near(const char *what, double value, double known, double band)
{
   const double off = 100.0 * (value / known - 1.0);
   const bool in = std::abs(off) <= band;
   std::printf("  %-52s %12.6g  known %12.6g  %+7.2f%%%s\n", what, value, known, off, in ? "" : "   OUTSIDE");
   good = good && in;
}

/// A mesh of the cubes for which `full` is above 0. The attribute of a cube is 1 + kind(cube).
/// `face` names the outer faces, by their middle and their cube.
template <class Full, class Kind, class Face>
Mesh cubes(const int (&n)[3], double h, Full full, Kind kind, Face face)
{
   const auto node = [&](int i, int j, int k) { return i + (n[0] + 1) * (j + (n[1] + 1) * k); };
   std::vector<int> number((n[0] + 1) * (n[1] + 1) * (n[2] + 1), -1);
   std::vector<std::array<int, 3>> used;
   int points = 0;
   static const int corner[8][3] = {{0, 0, 0}, {1, 0, 0}, {1, 1, 0}, {0, 1, 0}, {0, 0, 1}, {1, 0, 1}, {1, 1, 1}, {0, 1, 1}};
   for (int k = 0; k < n[2]; k++)
      for (int j = 0; j < n[1]; j++)
         for (int i = 0; i < n[0]; i++)
            if (full(i, j, k))
            {
               used.push_back({i, j, k});
               for (const auto &c : corner)
               {
                  int &at = number[node(i + c[0], j + c[1], k + c[2])];
                  if (at < 0) { at = points++; }
               }
            }
   Mesh mesh(3, points, int(used.size()));
   std::vector<std::array<double, 3>> places(points);
   for (int k = 0; k <= n[2]; k++)
      for (int j = 0; j <= n[1]; j++)
         for (int i = 0; i <= n[0]; i++)
            if (const int at = number[node(i, j, k)]; at >= 0) { places[at] = {i * h, j * h, k * h}; }
   for (const auto &p : places) { mesh.AddVertex(p[0], p[1], p[2]); }
   for (const auto &c : used)
   {
      int v[8];
      for (int a = 0; a < 8; a++) { v[a] = number[node(c[0] + corner[a][0], c[1] + corner[a][1], c[2] + corner[a][2])]; }
      mesh.AddHex(v, 1 + kind(c[0], c[1], c[2]));
   }
   mesh.FinalizeHexMesh(1, 0, true);
   for (int b = 0; b < mesh.GetNBE(); b++)
   {
      Array<int> v;
      mesh.GetBdrElementVertices(b, v);
      double corners[4][3], middle[3] = {};
      for (int a = 0; a < 4; a++)
         for (int d = 0; d < 3; d++) { corners[a][d] = mesh.GetVertex(v[a])[d]; middle[d] += corners[a][d] / 4; }
      int cube, side;
      mesh.GetBdrElementAdjacentElement(b, cube, side);
      mesh.SetBdrAttribute(b, face(corners, middle, mesh.GetAttribute(cube)));
   }
   mesh.SetAttributes();
   return mesh;
}

// ---------------------------------------------------------------------------------------------------------- bracket

constexpr int parts = 64; // Each cube is asked at 4 x 4 x 4 points how full it is, as in our own trial.

bool in_bracket(double x, double y, double z)
{
   const auto screw = [&](double a, double b) { return std::hypot(y - a, z - b) < 2.75; };
   const bool plate = x < 5, shelf = z > 55, rib = std::abs(y - 20) < 2.5 && 60 - x >= (55 - z) * 1.09;
   if (!(plate || shelf || rib)) { return false; }
   if (plate && (screw(8, 12) || screw(32, 12) || screw(8, 44) || screw(32, 44))) { return false; }
   return !(shelf && std::hypot(x - 45, y - 20) < 6);
}

/// Conjugate gradients, helped by a cycle over the orders 1, 2, 4. Only order 1 is written out as a matrix.
class Orders : public GeometricMultigrid
{
public:
   Orders(FiniteElementSpaceHierarchy &spaces, Array<int> &held, Coefficient &lambda, Coefficient &mu)
      : GeometricMultigrid(spaces, held)
   {
      for (int level = 0; level < spaces.GetNumLevels(); level++)
      {
         auto &space = spaces.GetFESpaceAtLevel(level);
         auto *form = new BilinearForm(&space);
         if (level > 0) { form->SetAssemblyLevel(AssemblyLevel::PARTIAL); }
         form->AddDomainIntegrator(new ElasticityIntegrator(lambda, mu));
         form->Assemble();
         bfs.Append(form);
         if (level == 0)
         {
            coarse = std::make_unique<SparseMatrix>();
            form->FormSystemMatrix(*essentialTrueDofs[0], *coarse);
            smooth = std::make_unique<GSSmoother>(*coarse);
            auto *solve = new CGSolver();
            solve->SetPrintLevel(-1);
            solve->SetMaxIter(1000);
            solve->SetRelTol(1e-3);
            solve->SetOperator(*coarse);
            solve->SetPreconditioner(*smooth);
            AddLevel(coarse.get(), solve, false, true);
         }
         else
         {
            OperatorPtr matrix;
            matrix.SetType(Operator::ANY_TYPE);
            form->FormSystemMatrix(*essentialTrueDofs[level], matrix);
            matrix.SetOperatorOwner(false);
            Vector diagonal(space.GetTrueVSize());
            form->AssembleDiagonal(diagonal);
            AddLevel(matrix.Ptr(), new OperatorChebyshevSmoother(*matrix, diagonal, *essentialTrueDofs[level], 3), true, true);
         }
      }
      SetCycleType(CycleType::VCYCLE, 1, 1);
   }

private:
   std::unique_ptr<SparseMatrix> coarse;
   std::unique_ptr<GSSmoother> smooth;
};

void bracket(int order, int fine, double tolerance)
{
   const double h = 1.0 / fine, E = 68.9e3, nu = 0.33;
   const int n[3] = {60 * fine, 40 * fine, 60 * fine};
   auto start = Clock::now();
   std::vector<int> fill(n[0] * n[1] * n[2]);
   const auto cell = [&](int i, int j, int k) { return i + n[0] * (j + n[1] * k); };
   for (int k = 0; k < n[2]; k++)
      for (int j = 0; j < n[1]; j++)
         for (int i = 0; i < n[0]; i++)
            for (int a = 0; a < parts; a++)
               fill[cell(i, j, k)] += in_bracket((i + (a % 4 + 0.5) / 4) * h, (j + (a / 4 % 4 + 0.5) / 4) * h, (k + (a / 16 + 0.5) / 4) * h);
   // 1: nothing on it. 2: held by a screw. 2 + f: the load stands on a cube that is f parts full.
   auto mesh = cubes(n, h, [&](int i, int j, int k) { return fill[cell(i, j, k)] > 0; },
                     [&](int i, int j, int k) { return fill[cell(i, j, k)] - 1; },
                     [&](const double (&corners)[4][3], const double *middle, int full)
   {
      if (middle[0] < 1e-9)
         for (const auto &s : {std::pair{8., 12.}, {32., 12.}, {8., 44.}, {32., 44.}})
         {
            bool all = true;
            for (const auto &c : corners) { all = all && std::hypot(c[1] - s.first, c[2] - s.second) < 5.5; }
            if (all) { return 2; }
         }
      return middle[2] > 60 - 1e-9 && middle[0] > 35 ? 2 + full : 1;
   });
   Vector lambdas(parts), mus(parts), pushes(2 + parts);
   pushes = 0.0;
   for (int f = 1; f <= parts; f++)
   {
      lambdas(f - 1) = E * nu / ((1 + nu) * (1 - 2 * nu)) * f / parts;
      mus(f - 1) = E / (2 * (1 + nu)) * f / parts;
      pushes(1 + f) = -double(f) / parts;
   }
   double area = 0;
   for (int b = 0; b < mesh.GetNBE(); b++) { area -= pushes(mesh.GetBdrAttribute(b) - 1) * h * h; }
   pushes *= 300 / area;
   PWConstCoefficient lambda(lambdas), mu(mus), push(pushes);
   VectorArrayCoefficient load(3);
   load.Set(2, &push, false);

   std::vector<std::unique_ptr<H1_FECollection>> kinds;
   kinds.push_back(std::make_unique<H1_FECollection>(1, 3));
   auto *first = new FiniteElementSpace(&mesh, kinds[0].get(), 3, Ordering::byNODES);
   FiniteElementSpaceHierarchy spaces(&mesh, first, false, true);
   for (int o = 2; o <= order; o *= 2)
   {
      kinds.push_back(std::make_unique<H1_FECollection>(o, 3));
      spaces.AddOrderRefinedLevel(kinds.back().get(), 3, Ordering::byNODES);
   }
   auto &space = spaces.GetFinestFESpace();
   LinearForm b(&space);
   b.AddBoundaryIntegrator(new VectorBoundaryLFIntegrator(load));
   b.Assemble();
   GridFunction u(&space);
   u = 0.0;
   Array<int> held(mesh.bdr_attributes.Max());
   held = 0;
   held[1] = 1;

   CGSolver solve;
   solve.SetRelTol(tolerance);
   solve.SetMaxIter(3000);
   Vector X, B;
   double made = 0, took = 0;
   if (order == 1)
   {
      BilinearForm form(&space);
      form.AddDomainIntegrator(new ElasticityIntegrator(lambda, mu));
      form.Assemble();
      Array<int> dofs;
      space.GetEssentialTrueDofs(held, dofs);
      SparseMatrix A;
      form.FormLinearSystem(dofs, u, b, A, X, B);
      GSSmoother smooth(A);
      solve.SetOperator(A);
      solve.SetPreconditioner(smooth);
      made = since(start);
      start = Clock::now();
      solve.Mult(B, X);
      took = since(start);
      form.RecoverFEMSolution(X, b, u);
   }
   else
   {
      Orders cycle(spaces, held, lambda, mu);
      OperatorPtr A;
      cycle.FormFineLinearSystem(u, b, A, X, B);
      solve.SetOperator(*A);
      solve.SetPreconditioner(cycle);
      made = since(start);
      start = Clock::now();
      solve.Mult(B, X);
      took = since(start);
      cycle.RecoverFineFEMSolution(X, b, u);
   }
   MFEM_VERIFY(solve.GetConverged(), "the bracket did not settle");

   std::vector<double> stress;
   const IntegrationPoint &centre = Geometries.GetCenter(Geometry::CUBE);
   for (int e = 0; e < mesh.GetNE(); e++)
   {
      if (mesh.GetAttribute(e) <= parts / 2) { continue; }
      auto &at = *mesh.GetElementTransformation(e);
      at.SetIntPoint(&centre);
      DenseMatrix g;
      u.GetVectorGradient(at, g);
      const double m = E / (2 * (1 + nu)), trace = g.Trace(), l = E * nu / ((1 + nu) * (1 - 2 * nu));
      double s[3], t = 0;
      for (int d = 0; d < 3; d++)
      {
         s[d] = l * trace + 2 * m * g(d, d);
         t += std::pow(m * (g(d, (d + 1) % 3) + g((d + 1) % 3, d)), 2);
      }
      stress.push_back(std::sqrt(0.5 * (std::pow(s[0] - s[1], 2) + std::pow(s[1] - s[2], 2) + std::pow(s[2] - s[0], 2)) + 3 * t));
   }
   std::sort(stress.begin(), stress.end());
   const double work = b * u;
   Vector down(u.GetData() + space.GetNDofs() * 2, space.GetNDofs());
   std::printf("Bracket, order %d, cubes of %g mm: %d cubes, %d unknowns, to %g\n", order, h, mesh.GetNE(), space.GetTrueVSize(), tolerance);
   std::printf("  %.2f s to set up, %d steps in %.2f s, %.0f MB\n", made, solve.GetNumIterations(), took, megabytes());
   std::printf("  work %.6f N mm, sinks %.6f mm, stress 99.9%% %.4f MPa, most %.3f\n", work, -down.Min(), stress[stress.size() * 999 / 1000], stress.back());
   // Our trial's plain cubes ask the same question, so order 1 has to give the same number.
   if (order == 1 && fine == 1) { near("work of the load against our plain cubes, N mm", work, 4.523990, 0.001); }
}

// ---------------------------------------------------------------------------------------------------------- direct

/// Solves a symmetric matrix outright. MFEM brings no such solver of its own, and without one neither a thin strip nor
/// an antenna settles. This one keeps a band round the diagonal, so it is only for a few thousand unknowns.
template <class Number>
class Band
{
public:
   /// `at(row, place)` is the number at a place of `shape`'s row.
   template <class At>
   Band(const SparseMatrix &shape, At at) : n(shape.Height()), order(n), turn(n)
   {
      // Neighbours get numbers that are close (Cuthill and McKee), from both ends.
      const int *I = shape.GetI(), *J = shape.GetJ();
      std::vector<char> seen(n, 0);
      const auto walk = [&](int from)
      {
         std::fill(seen.begin(), seen.end(), 0);
         int done = 0, put = 0;
         const auto add = [&](int v) { seen[v] = 1; order[put++] = v; };
         add(from);
         for (int next = 0; put < n || done < put; )
         {
            if (done == put)
            {
               while (seen[next]) { next++; }
               add(next);
            }
            const int v = order[done++], first = put;
            for (int p = I[v]; p < I[v + 1]; p++) { if (!seen[J[p]]) { add(J[p]); } }
            std::sort(order.begin() + first, order.begin() + put, [&](int a, int b) { return I[a + 1] - I[a] < I[b + 1] - I[b]; });
         }
      };
      walk(0);
      walk(order[n - 1]);
      for (int i = 0; i < n; i++) { turn[order[i]] = i; }
      for (int r = 0; r < n; r++)
         for (int p = I[r]; p < I[r + 1]; p++) { width = std::max(width, turn[r] - turn[J[p]]); }
      line = width + 1;
      band.assign(std::size_t(n) * line, Number(0));
      for (int r = 0; r < n; r++)
         for (int p = I[r]; p < I[r + 1]; p++)
         {
            const int i = turn[r], j = turn[J[p]];
            if (j >= i) { row(i)[j - i] += at(r, p); }
         }
      for (int i = 0; i < n; i++)
      {
         Number *top = row(i);
         MFEM_VERIFY(std::abs(top[0]) > 0, "a matrix that cannot be solved");
         const int reach = std::min(width, n - 1 - i);
         for (int a = 1; a <= reach; a++)
         {
            if (top[a] == Number(0)) { continue; }
            const Number share = top[a] / top[0];
            Number *below = row(i + a) - a;
            for (int b = a; b <= reach; b++) { below[b] -= share * top[b]; }
         }
      }
   }

   void solve(std::vector<Number> &x) const
   {
      std::vector<Number> y(n);
      for (int i = 0; i < n; i++) { y[i] = x[order[i]]; }
      for (int i = 0; i < n; i++)
      {
         const Number share = y[i] / row(i)[0];
         for (int a = 1; a <= std::min(width, n - 1 - i); a++) { y[i + a] -= share * row(i)[a]; }
      }
      for (int i = n - 1; i >= 0; i--)
      {
         for (int a = 1; a <= std::min(width, n - 1 - i); a++) { y[i] -= row(i)[a] * y[i + a]; }
         y[i] /= row(i)[0];
      }
      for (int i = 0; i < n; i++) { x[order[i]] = y[i]; }
   }

private:
   Number *row(int i) { return band.data() + std::size_t(i) * line; }
   const Number *row(int i) const { return band.data() + std::size_t(i) * line; }
   int n, width = 0, line = 1;
   std::vector<int> order, turn;
   std::vector<Number> band;
};

/// The same, where MFEM asks for one of its solvers.
class Direct : public Solver
{
public:
   void SetOperator(const Operator &to) override
   {
      const auto &matrix = dynamic_cast<const SparseMatrix &>(to);
      height = width = matrix.Height();
      const real_t *values = matrix.GetData();
      band = std::make_unique<Band<double>>(matrix, [=](int, int p) { return values[p]; });
   }
   void Mult(const Vector &b, Vector &x) const override
   {
      std::vector<double> at(b.begin(), b.end());
      band->solve(at);
      std::copy(at.begin(), at.end(), x.begin());
   }

private:
   std::unique_ptr<Band<double>> band;
};

// ----------------------------------------------------------------------------------------------------------- rubber

/// Newton's method, the load in steps. Millimetres, megapascals.
void bend(double load, double known_down, double known_in)
{
   const double L = 100, thick = 2, E = 2.0, nu = 0.3; // Soft foam rubber. Its Poisson's ratio keeps the formula's beam.
   Mesh mesh = Mesh::MakeCartesian3D(50, 1, 1, Element::HEXAHEDRON, L, thick, thick);
   H1_FECollection kind(2, 3);
   FiniteElementSpace space(&mesh, &kind, 3);
   const double stiff = E * std::pow(thick, 4) / 12;
   NeoHookeanModel rubber(E / (2 * (1 + nu)), E / (3 * (1 - 2 * nu)));
   NonlinearForm form(&space);
   form.AddDomainIntegrator(new HyperelasticNLFIntegrator(&rubber));
   Array<int> held(mesh.bdr_attributes.Max()), dofs;
   held = 0;
   held[4] = 1; // x = 0
   form.SetEssentialBC(held);
   space.GetEssentialTrueDofs(held, dofs);
   Vector pushes(mesh.bdr_attributes.Max());
   pushes = 0.0;
   pushes(2) = -load * stiff / (L * L) / (thick * thick); // x = L
   PWConstCoefficient push(pushes);
   VectorArrayCoefficient traction(3);
   traction.Set(2, &push, false);
   LinearForm b(&space);
   b.AddBoundaryIntegrator(new VectorBoundaryLFIntegrator(traction));
   b.Assemble();

   Direct direct;
   NewtonSolver newton;
   newton.SetOperator(form);
   newton.SetSolver(direct);
   newton.SetRelTol(1e-8);
   newton.SetAbsTol(1e-10);
   newton.SetMaxIter(30);
   newton.iterative_mode = true;

   GridFunction x(&space), x0(&space);
   VectorFunctionCoefficient same(3, [](const Vector &p, Vector &q) { q = p; });
   x0.ProjectCoefficient(same);
   x = x0;
   const auto start = Clock::now();
   const int steps = 20;
   int rounds = 0;
   for (int step = 1; step <= steps; step++)
   {
      Vector now(b);
      now *= double(step) / steps;
      for (int d : dofs) { now(d) = 0.0; }
      newton.Mult(now, x);
      MFEM_VERIFY(newton.GetConverged(), "the rubber did not settle at step " << step);
      rounds += newton.GetNumIterations();
   }
   // The middle of the free end.
   IntegrationPoint tip;
   double down = 0, in = 0;
   for (int e = 0; e < mesh.GetNE(); e++)
   {
      Vector c;
      mesh.GetElementCenter(e, c);
      if (c(0) < L - 1.0 - 1e-9) { continue; }
      tip.Set3(1.0, 0.5, 0.5);
      Vector p, p0;
      x.GetVectorValue(e, tip, p);
      x0.GetVectorValue(e, tip, p0);
      down = p0(2) - p(2);
      in = p0(0) - p(0);
   }
   std::printf("Rubber strip, end load %g EI/L2: %d unknowns, %d rounds in %.2f s\n", load, space.GetTrueVSize(), rounds, since(start));
   near("the end goes down, of its length", down / L, known_down, 1.0);
   near("the end comes in, of its length", in / L, known_in, 1.0);
}

void stretch(double times)
{
   // Rubber with one material number, and hard to squeeze. Pulled to `times` its length it needs mu (t - 1/t2).
   const double mu = 0.5, bulk = 500;
   Mesh mesh = Mesh::MakeCartesian3D(4, 2, 2, Element::HEXAHEDRON, 20, 10, 10);
   H1_FECollection kind(2, 3);
   FiniteElementSpace space(&mesh, &kind, 3);
   NeoHookeanModel rubber(mu, bulk);
   NonlinearForm form(&space);
   form.AddDomainIntegrator(new HyperelasticNLFIntegrator(&rubber));
   // Free to grow thin: held only square to x = 0, y = 0, z = 0; the far end is moved.
   Array<int> dofs, some, face(6);
   const int planes[3] = {4, 1, 0};
   for (int d = 0; d < 3; d++)
   {
      face = 0;
      face[planes[d]] = 1;
      space.GetEssentialTrueDofs(face, some, d);
      dofs.Append(some);
   }
   face = 0;
   face[2] = 1;
   Array<int> far;
   space.GetEssentialTrueDofs(face, far, 0);
   dofs.Append(far);
   dofs.Sort();
   dofs.Unique();
   form.SetEssentialTrueDofs(dofs);
   Direct direct;
   NewtonSolver newton;
   newton.SetOperator(form);
   newton.SetSolver(direct);
   newton.SetRelTol(1e-9);
   newton.SetAbsTol(1e-9);
   newton.SetMaxIter(40);
   newton.iterative_mode = true;
   GridFunction x(&space);
   VectorFunctionCoefficient same(3, [](const Vector &p, Vector &q) { q = p; });
   x.ProjectCoefficient(same);
   const auto start = Clock::now();
   const int steps = 20;
   double before = 1;
   Vector none;
   for (int step = 1; step <= steps; step++)
   {
      const double now = 1 + (times - 1) * step / steps, more = now / before, thin = 1 / std::sqrt(more);
      for (int i = 0; i < space.GetNDofs(); i++)
         for (int d = 0; d < 3; d++) { x(space.DofToVDof(i, d)) *= d == 0 ? more : thin; }
      before = now;
      newton.Mult(none, x);
      MFEM_VERIFY(newton.GetConverged(), "the strap did not settle at step " << step);
   }
   Vector force(space.GetVSize());
   NonlinearForm all(&space);
   all.AddDomainIntegrator(new HyperelasticNLFIntegrator(&rubber));
   all.Mult(x, force);
   double pull = 0;
   for (int d : far) { pull += force(d); }
   std::printf("Rubber strap pulled to %g times its length, %.2f s\n", times, since(start));
   near("force, N", pull, 100 * mu * (times - 1 / (times * times)), 1.0);
}

// ------------------------------------------------------------------------------------------------------------- loop

/// A round wire loop with the same current everywhere, in a box of air that lets waves out.
/// Lengths in wavelengths.
void loop(double radius, int n, int order)
{
   const double pi = M_PI, k = 2 * pi, eta = 376.730313668, box = 1.0, wire = 0.04;
   Mesh mesh = Mesh::MakeCartesian3D(n, n, n, Element::HEXAHEDRON, box, box, box);
   ND_FECollection kind(order, 3);
   FiniteElementSpace space(&mesh, &kind);
   // The current is spread over a ring as soft as a bell. It goes round, so no charge piles up. Its sum is 1 A.
   VectorFunctionCoefficient current(3, [=](const Vector &p, Vector &j)
   {
      const double x = p(0) - box / 2, y = p(1) - box / 2, z = p(2) - box / 2, r = std::hypot(x, y);
      const double q = ((r - radius) * (r - radius) + z * z) / (wire * wire), size = std::exp(-q) / (pi * wire * wire);
      j(0) = r > 1e-12 ? -y / r * size : 0;
      j(1) = r > 1e-12 ? x / r * size : 0;
      j(2) = 0;
   });
   const auto start = Clock::now();
   // curl curl E - k2 E = -i k eta J, and the sides take a wave that meets them head on: (K - k2 M + i k S) E = b.
   ConstantCoefficient one(1.0), minus(-k * k), zero(0.0), edge(k);
   BilinearForm air(&space), sides(&space);
   air.AddDomainIntegrator(new CurlCurlIntegrator(one));
   air.AddDomainIntegrator(new VectorFEMassIntegrator(minus));
   air.AddBoundaryIntegrator(new VectorFEMassIntegrator(zero));
   sides.AddDomainIntegrator(new VectorFEMassIntegrator(zero));
   sides.AddBoundaryIntegrator(new VectorFEMassIntegrator(edge));
   for (auto *form : {&air, &sides}) { form->Assemble(0); form->Finalize(0); }
   LinearForm j(&space);
   auto *pushed = new VectorFEDomainLFIntegrator(current);
   pushed->SetIntRule(&IntRules.Get(Geometry::CUBE, 16)); // The ring is thinner than a cube.
   j.AddDomainIntegrator(pushed);
   j.Assemble();

   using Number = std::complex<double>;
   const SparseMatrix &real = air.SpMat(), &imaginary = sides.SpMat();
   Band<Number> matrix(real, [&](int r, int p) { return Number(real.GetData()[p], imaginary(r, real.GetJ()[p])); });
   std::vector<Number> field(space.GetTrueVSize());
   for (int i = 0; i < j.Size(); i++) { field[i] = Number(0, -k * eta * j[i]); }
   matrix.solve(field);
   double ohms = 0; // The power that 1 A gives away, twice, because 1 A is its peak.
   for (int i = 0; i < j.Size(); i++) { ohms -= j[i] * field[i].real(); }

   // Known: what this very ring sends far away, from its formula. The sums are over its radius, height and direction.
   double known = 0;
   const int turns = 60, cuts = 80;
   for (int t = 0; t < turns; t++)
   {
      const double angle = (t + 0.5) * pi / turns;
      double sent = 0;
      for (int a = 0; a < cuts; a++)
         for (int c = 0; c < cuts; c++)
         {
            const double reach = 4 * wire, s = 2 * reach / cuts, r = radius - reach + (a + 0.5) * s, z = -reach + (c + 0.5) * s;
            if (r <= 0) { continue; }
            const double q = ((r - radius) * (r - radius) + z * z) / (wire * wire);
            sent += 2 * pi * std::exp(-q) / (pi * wire * wire) * r * jn(1, k * r * std::sin(angle)) * std::cos(k * z * std::cos(angle)) * s * s;
         }
      known += eta * k * k / (16 * pi * pi) * sent * sent * 2 * pi * std::sin(angle) * pi / turns;
   }
   std::printf("Loop antenna, %g wavelengths round, %d^3 cubes of order %d: %d complex unknowns, %.1f s, %.0f MB\n",
               2 * pi * radius, n, order, space.GetTrueVSize(), since(start), megabytes());
   near("radiation resistance, ohm", ohms, known, 10.0);
}

// ---------------------------------------------------------------------------------------------------------- refused

void refused()
{
   std::printf("Mistakes come back as a sentence\n");
   int caught = 0;
   for (const char *text : {"", "MFEM mesh v1.0\n\ndimension\n3\n\nelements\n1\n1 5 0 1 2 3 4 5 6 99\n", "not a mesh"})
   {
      try
      {
         std::istringstream in(text);
         Mesh mesh(in, 1, 1);
         std::printf("  taken: \"%.12s\"\n", text);
      }
      catch (const std::exception &error)
      {
         caught++;
         const std::string all = error.what();
         std::printf("  %s\n", all.substr(0, all.find('\n')).c_str());
      }
   }
   good = good && caught == 3;
}
} // namespace

int main(int count, char **words)
{
   const std::string what = count > 1 ? words[1] : "";
   try
   {
      if (what == "bracket")
      {
         bracket(count > 2 ? atoi(words[2]) : 1, count > 3 ? atoi(words[3]) : 1, count > 4 ? atof(words[4]) : 1e-6);
      }
      if (what.empty()) { bracket(1, 1, 1e-6); bracket(2, 1, 1e-6); }
      if (what.empty() || what == "rubber") { bend(2, 0.49346, 0.16064); bend(10, 0.81061, 0.55500); stretch(2); }
      if (what.empty() || what == "loop") { loop(count > 2 ? atof(words[2]) : 0.1, count > 3 ? atoi(words[3]) : 5, 2); }
      if (what.empty() || what == "refused") { refused(); }
   }
   catch (const std::exception &error)
   {
      std::printf("WRONG: %s\n", error.what());
      return 1;
   }
   std::puts(good ? "All inside their bands" : "WRONG");
   return good ? 0 : 1;
}
