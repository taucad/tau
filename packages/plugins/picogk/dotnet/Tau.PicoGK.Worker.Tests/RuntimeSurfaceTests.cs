using System.Reflection;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace Tau.PicoGK.Worker.Tests;

/// <summary>
/// The browser host compiles against the full framework reference pack but runs a trimmed runtime.
/// These cases drive the check that refuses a model naming framework code the runtime lacks, with
/// stand-in resolvers playing the trimmed runtime, and prove the real resolvers find nothing missing
/// on the full desktop runtime.
/// </summary>
public sealed class RuntimeSurfaceTests
{
    private static readonly MetadataReference[] Trusted =
        CompilationService.CreateReferences(AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") as string).ToArray();

    private static readonly CSharpParseOptions Latest = new(LanguageVersion.Latest);

    // The author's file and the implicit usings the worker compiles every model with.
    private static CSharpCompilation Compilation(string source, params MetadataReference[] extra) => CSharpCompilation.Create(
        "RuntimeSurfaceModel",
        [
            CSharpSyntaxTree.ParseText(source, Latest, "main.cs"),
            CSharpSyntaxTree.ParseText(
                "global using System; global using System.Collections.Generic; global using System.Linq; global using System.Threading.Tasks;",
                Latest,
                "<TauImplicitUsings>.g.cs"),
        ],
        Trusted.Concat(extra),
        new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true));

    private static byte[] Emit(CSharpCompilation compilation)
    {
        using var image = new MemoryStream();
        var result = compilation.Emit(image);
        Assert.True(result.Success, string.Join("\n", result.Diagnostics));
        return image.ToArray();
    }

    private static IReadOnlyList<RuntimeGap> Find(
        string source,
        Func<string, string, Type?>? resolve = null,
        Func<string, bool>? loads = null) =>
        RuntimeSurface.Find(Emit(Compilation(source)), resolve ?? RuntimeSurface.ResolveLoaded, loads ?? RuntimeSurface.AssemblyLoads);

    private const string Everyday = """
        using System.Collections.Concurrent;
        using System.Numerics;
        using System.Text;
        public static class Model {
            public static object Run() {
                List<int> list = [1, 2, 3];
                var dictionary = new ConcurrentDictionary<int, Vector3>();
                dictionary[1] = Vector3.Normalize(new Vector3(1, 2, 3));
                Parallel.ForEach(list, item => dictionary.TryAdd(item, Vector3.One));
                var text = new UTF8Encoding(false).GetString(Encoding.UTF8.GetBytes(string.Empty));
                return (list, dictionary, text, Environment.SpecialFolder.Desktop, new int[2, 2]);
            }
        }
        """;

    [Fact]
    public void TheFullRuntimeHoldsEverythingAnEverydayModelNames()
    {
        Assert.Empty(Find(Everyday));
    }

    [Fact]
    public void AMissingAssemblyIsReportedOncePerType()
    {
        // Whichever assembly defines it on this runtime; the browser compiles against the reference pack's.
        var home = typeof(System.Collections.Concurrent.ConcurrentDictionary<,>).Assembly.GetName().Name!;
        var gaps = Find(Everyday, loads: assembly => assembly != home);
        Assert.Contains(new RuntimeGap(home, "System.Collections.Concurrent.ConcurrentDictionary`2", null, true), gaps);
        Assert.All(gaps, gap => Assert.True(gap is { AssemblyMissing: true, Member: null }));
        Assert.Equal(gaps.Count, gaps.Select(gap => gap.Type).Distinct().Count());
    }

    [Fact]
    public void ATrimmedTypeInALoadedAssemblyIsReported()
    {
        var gaps = Find(Everyday, resolve: (assembly, type) =>
            type == "System.Text.UTF8Encoding" ? null : RuntimeSurface.ResolveLoaded(assembly, type));
        Assert.Contains(gaps, gap => gap is { Type: "System.Text.UTF8Encoding", Member: null, AssemblyMissing: false });
    }

    [Fact]
    public void NestedTypesResolveByTheirReflectionName()
    {
        var names = new List<string>();
        Find(Everyday, resolve: (assembly, type) =>
        {
            names.Add(type);
            return RuntimeSurface.ResolveLoaded(assembly, type);
        });
        Assert.Contains("System.Environment+SpecialFolder", names);
    }

    private sealed class Trimmed
    {
        public static void Overload(int value) => _ = value;
    }

    private sealed class Empty;

    [Fact]
    public void TrimmedMembersFieldsConstructorsAndOverloadsAreReported()
    {
        const string source = """
            public static class Model {
                public static object Run(string path) {
                    var first = System.Text.RegularExpressions.Regex.Match(path, "a");
                    var second = System.Text.RegularExpressions.Regex.Match(path, "a", System.Text.RegularExpressions.RegexOptions.None);
                    var parsed = System.Text.RegularExpressions.Regex.IsMatch(path, "b");
                    return (first, second, parsed, string.Empty, new System.Text.StringBuilder(16), System.Text.RegularExpressions.Regex.Escape(path));
                }
            }
            """;
        var gaps = Find(source, resolve: (assembly, type) => type switch
        {
            "System.Text.RegularExpressions.Regex" => typeof(Trimmed),
            "System.String" => typeof(Empty),
            "System.Text.StringBuilder" => typeof(Empty),
            _ => RuntimeSurface.ResolveLoaded(assembly, type),
        });
        // Both Match overloads miss the same member, so it is reported once.
        Assert.Single(gaps, gap => gap.Member == "Match");
        Assert.Contains(gaps, gap => gap is { Type: "System.String", Member: "Empty" });
        Assert.Contains(gaps, gap => gap is { Type: "System.Text.StringBuilder", Member: ".ctor" });
        Assert.Contains(gaps, gap => gap.Member == "IsMatch");
    }

    [Fact]
    public void AnOverloadWithOtherParametersDoesNotCount()
    {
        const string source = """
            public static class Model {
                public static void Run() => Model.Trimmed.Overload(1, 2);
                public static class Trimmed { public static void Overload(int a, int b) { } }
            }
            """;
        Assert.Empty(Find(source));
        var gaps = Find(
            "public static class Model { public static int Run(string path) => path.IndexOf('a', 0, 1); }",
            resolve: (assembly, type) => type == "System.String" ? typeof(Trimmed) : RuntimeSurface.ResolveLoaded(assembly, type));
        Assert.Contains(gaps, gap => gap is { Type: "System.String", Member: "IndexOf" });
        var overloads = Find(
            "public static class Model { public static void Run() => System.Text.RegularExpressions.Regex.CacheSize = 1; }",
            resolve: (assembly, type) => type == "System.Text.RegularExpressions.Regex" ? typeof(Trimmed) : RuntimeSurface.ResolveLoaded(assembly, type));
        Assert.Contains(overloads, gap => gap.Member == "set_CacheSize");
        var kept = Find(
            "public static class Model { public static void Run() => Holder.Overload(1); } public static class Holder { public static void Overload(int value) { } }");
        Assert.Empty(kept);
        // Trimmed keeps only a parameterless constructor.
        var wrongCount = Find(
            "public static class Model { public static object Run() => new System.Text.StringBuilder(16); }",
            resolve: (assembly, type) => type == "System.Text.StringBuilder" ? typeof(Trimmed) : RuntimeSurface.ResolveLoaded(assembly, type));
        Assert.Contains(wrongCount, gap => gap.Member == ".ctor");
    }

    [Fact]
    public void GenericArrayVarargAndOwnGenericParentsAreHandled()
    {
        const string source = """
            public sealed class Box<T> { public void Put(T value) { } }
            public static class Model {
                public static void Variadic(__arglist) { }
                public static object Run() {
                    var list = new List<int>(); list.Add(1);
                    var grid = new int[2, 2]; grid[0, 0] = 1;
                    new Box<int>().Put(1);
                    Variadic(__arglist(1));
                    return (list, grid);
                }
            }
            """;
        Assert.Empty(Find(source));
        var gaps = Find(source, resolve: (assembly, type) =>
            type == "System.Collections.Generic.List`1" ? typeof(Empty) : RuntimeSurface.ResolveLoaded(assembly, type));
        Assert.Contains(gaps, gap => gap is { Type: "System.Collections.Generic.List`1", Member: "Add" });
        // A missing type's members are not reported again.
        var missing = Find(source, resolve: (assembly, type) =>
            type == "System.Collections.Generic.List`1" ? null : RuntimeSurface.ResolveLoaded(assembly, type));
        Assert.Equal("System.Collections.Generic.List`1", Assert.Single(missing).Type);
    }

    [Fact]
    public void TypesInAnotherModuleOfTheModelAreItsOwn()
    {
        var module = CSharpCompilation.Create(
            "Helper",
            [CSharpSyntaxTree.ParseText("public static class Helper { public static int Value() => 1; }")],
            Trusted,
            new CSharpCompilationOptions(OutputKind.NetModule));
        var reference = ModuleMetadata.CreateFromImage(Emit(module)).GetReference();
        var image = Emit(Compilation("public static class Model { public static int Run() => Helper.Value(); }", reference));
        Assert.Empty(RuntimeSurface.Find(
            image,
            (assembly, type) => type == "Helper" ? null : RuntimeSurface.ResolveLoaded(assembly, type),
            RuntimeSurface.AssemblyLoads));
    }

    [Fact]
    public void AGlobalNamespaceTypeInAnotherAssemblyIsNamedWithoutANamespace()
    {
        var library = CSharpCompilation.Create(
            "Library",
            [CSharpSyntaxTree.ParseText("public static class Shared { public static int Value() => 1; }")],
            Trusted,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var reference = MetadataReference.CreateFromImage(Emit(library));
        var image = Emit(Compilation("public static class Model { public static int Run() => Shared.Value(); }", reference));
        var gaps = RuntimeSurface.Find(image, RuntimeSurface.ResolveLoaded, assembly => assembly != "Library");
        Assert.Equal(new RuntimeGap("Library", "Shared", null, true), Assert.Single(gaps));
    }

    [Fact]
    public void TheLoadedRuntimeAnswersForMissingAssembliesAndTypes()
    {
        Assert.False(RuntimeSurface.AssemblyLoads("Tau.Absent.Assembly"));
        Assert.True(RuntimeSurface.AssemblyLoads("System.Runtime"));
        Assert.Null(RuntimeSurface.ResolveLoaded("System.Runtime", "System.AbsentType"));
        Assert.Null(RuntimeSurface.ResolveLoaded("Tau.Absent.Assembly", "System.String"));
    }

    private static IReadOnlyList<Issue> Refuse(string source, params RuntimeGap[] gaps)
    {
        var compilation = Compilation(source).AddSyntaxTrees(
            CSharpSyntaxTree.ParseText("public static class Unnamed { public static List<int> Values() => [1]; }", Latest));
        var issues = CompilationService.RuntimeGapIssues(compilation, gaps);
        Assert.Equal(gaps, issues.Select(issue => issue.Gap));
        return [.. issues.Select(issue => issue.Issue)];
    }

    [Fact]
    public void NoGapRefusesNothing()
    {
        Assert.Empty(CompilationService.RuntimeGapIssues(Compilation("public static class Model { }"), []));
    }

    private static readonly RuntimeGap[] Reachable =
    [
        new("System.Diagnostics.Process", "System.Diagnostics.Process", null, true),
        new("System.Diagnostics.Process", "System.Diagnostics.ProcessStartInfo", null, true),
        new("System.Text.RegularExpressions", "System.Text.RegularExpressions.Regex", "Matches", false),
        new("System.Text.RegularExpressions", "System.Text.RegularExpressions.Regex", "Replace", false),
        new("System.Collections.Immutable", "System.Collections.Frozen.FrozenSet", null, false),
    ];

    private static IReadOnlyList<RuntimeGap> Reached(Exception error) => RuntimeSurface.Reached(error, Reachable, gap => gap);

    [Fact]
    public void AMissingAssemblyReachesOnlyItsOwnGaps()
    {
        var load = new FileNotFoundException(
            "Could not load file or assembly",
            "System.Diagnostics.Process, Version=11.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a");
        Assert.Equal(Reachable[..2], Reached(new TargetInvocationException(load)));
        Assert.Equal(Reachable[..2], Reached(new FileLoadException("Could not load", "System.Diagnostics.Process")));
    }

    [Fact]
    public void AModelsOwnMissingFileIsNotAGap()
    {
        Assert.Empty(Reached(new FileNotFoundException("Could not find file", "/workspace/mesh-cache/v3.bin")));
        Assert.Empty(Reached(new FileNotFoundException("Could not find file")));
        Assert.Empty(Reached(new FileLoadException("Could not load")));
        Assert.Empty(Reached(new InvalidOperationException("Exact mesh CSG failed", new IOException("disk"))));
        Assert.Empty(RuntimeSurface.Reached(new TypeLoadException("trimmed"), Array.Empty<RuntimeGap>(), gap => gap));
    }

    [Fact]
    public void AMissingTypeOrMemberReachesTheGapsItNames()
    {
        Assert.Equal(
            [Reachable[4]],
            Reached(new TypeLoadException("Could not resolve type 'System.Collections.Frozen.FrozenSet' in 'System.Collections.Immutable'")));
        // The runtime's TypeName, set through the private serialization constructor, matches on its own.
        var named = (TypeLoadException)typeof(TypeLoadException).GetConstructor(
            BindingFlags.NonPublic | BindingFlags.Instance, [typeof(string), typeof(string), typeof(string), typeof(int)])!
            .Invoke(["System.Collections.Frozen.FrozenSet", "System.Collections.Immutable", null, 0]);
        Assert.Equal([Reachable[4]], Reached(new TypeInitializationException("Model", named)));
        Assert.Equal(
            [Reachable[2]],
            Reached(new MissingMethodException("Method not found: 'System.Text.RegularExpressions.Regex.Matches(System.String, System.String)'.")));
    }

    [Fact]
    public void AMissingTypeOrMemberThatNamesNoGapKeepsItsOwnError()
    {
        Assert.Empty(Reached(new TypeLoadException("Could not load type 'Model.Absent'")));
        Assert.Empty(Reached(new MissingFieldException("Field not found: 'Model.Absent'.")));
        // A member of the same name on another type is not the gap.
        Assert.Empty(Reached(new MissingMethodException("Method not found: 'Model.Matches()'.")));
    }

    [Fact]
    public void ACollectionExpressionThatBuildsAListIsLocatedWithItsRewrite()
    {
        const string source = """
            namespace Other { public sealed class List<T> : System.Collections.Generic.List<T> { } }
            public static class Model {
                public static object Run() {
                    int[] array = [1];
                    HashSet<int> set = [1];
                    Other.List<int> other = [1];
                    List<int> list = [1, 2];
                    return (array, set, other, list);
                }
            }
            """;
        var issue = Assert.Single(Refuse(source, new RuntimeGap(
            "System.Runtime.InteropServices", "System.Runtime.InteropServices.CollectionsMarshal", null, true)));
        Assert.Equal("CS_TAU_BROWSER_API", issue.Code);
        Assert.Equal(
            "'System.Runtime.InteropServices.CollectionsMarshal' is not available in the browser: the browser runtime does not include the 'System.Runtime.InteropServices' assembly. A collection expression '[...]' that builds a List<T> uses it; write 'new List<T> { ... }' instead.",
            issue.Message);
        Assert.Equal(new Location("main.cs", 7, 26), issue.Location);
    }

    [Fact]
    public void ANamedTypeOrMemberIsLocatedWhereTheAuthorUsesIt()
    {
        const string source = """
            using System.Text;
            public static class Model {
                public sealed class Inner { public static int Size => 1; }
                public static object Run() {
                    List<int> list = [1];
                    var builder = new StringBuilder();
                    builder.Append(1);
                    return (list, Inner.Size, builder.Length);
                }
            }
            """;
        var issues = Refuse(
            source,
            new RuntimeGap("System.Runtime", "System.Text.StringBuilder", "Append", false),
            new RuntimeGap("System.Runtime", "System.Text.StringBuilder", ".ctor", false),
            new RuntimeGap("RuntimeSurfaceModel", "Model+Inner", null, false),
            new RuntimeGap("System.Runtime", "System.Text.StringBuilder", "Capacity", false),
            new RuntimeGap("System.Runtime.InteropServices", "System.Runtime.InteropServices.CollectionsMarshal", null, true));
        Assert.Equal(5, issues.Count);
        Assert.Equal(
            "'System.Text.StringBuilder.Append' is not available in the browser: the browser runtime's 'System.Runtime' does not include it. Use another API, or build this model in Tau Desktop.",
            issues[0].Message);
        Assert.Equal(new Location("main.cs", 7, 17), issues[0].Location);
        Assert.Equal(new Location("main.cs", 6, 23), issues[1].Location);
        Assert.StartsWith("'Model.Inner' is not available", issues[2].Message);
        Assert.Equal(new Location("main.cs", 8, 23), issues[2].Location);
        // No author syntax names it: reported without a location.
        Assert.Null(issues[3].Location);
        // The unnamed tree's List<T> collection expression is not the author's, so this one is reported.
        Assert.Equal(new Location("main.cs", 5, 26), issues[4].Location);
    }

    [Fact]
    public void AGapThatNoSyntaxExplainsIsReportedWithoutALocation()
    {
        var issues = Refuse(
            "namespace Space { public static class Model { public static int Run() => 1; } }",
            new RuntimeGap("System.Runtime.InteropServices", "System.Runtime.InteropServices.CollectionsMarshal", null, true));
        Assert.Null(Assert.Single(issues).Location);
    }
}
