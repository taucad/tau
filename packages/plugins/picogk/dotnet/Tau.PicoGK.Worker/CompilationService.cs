using System.Buffers.Binary;
using System.Collections.Immutable;
using System.ComponentModel.DataAnnotations;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
#if PICOGK_BROWSER
using PicoVoxel.Sdf.Generator;
#endif
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Tau.PicoGK.Worker;

internal enum ParameterKind
{
    Boolean,
    Integer,
    Single,
    Double,
    String,
    Enum,
}

internal sealed record ParameterDefinition(
    string Name,
    ParameterKind Kind,
    object DefaultValue,
    double? Minimum,
    double? Maximum,
    string? Title,
    string? Description,
    int? Order,
    IReadOnlyList<string>? EnumValues);

#if PICOGK_BROWSER
internal sealed record CompiledEntryPoint(string TypeName, string MethodName, bool HasArguments);
#endif

/// <summary>A framework API the model names that the browser runtime lacks, and how to report it.</summary>
internal sealed record RuntimeGapIssue(RuntimeGap Gap, Issue Issue);

internal sealed record CompiledModel(
#if PICOGK_BROWSER
    CompiledEntryPoint EntryPoint,
    IReadOnlyList<RuntimeGapIssue> RuntimeGaps,
#endif
    byte[] Assembly,
    byte[] Pdb,
    IReadOnlyList<ParameterDefinition> Parameters,
    IReadOnlyDictionary<string, object?> Defaults,
    IReadOnlyDictionary<string, object?> JsonSchema,
    CompilationTimings Timings);

/// <summary>
/// One parsed project C# file and whether it is a program: top-level statements or a static
/// <c>Main</c> method. Every other file is a helper that any program may use.
/// </summary>
internal sealed record ProjectSource(
    string Path,
    byte[] Content,
    SyntaxTree Tree,
    bool HasTopLevelStatements,
    IReadOnlyList<MethodDeclarationSyntax> MainMethods)
{
    internal bool IsProgram => HasTopLevelStatements || MainMethods.Count > 0;
}

internal sealed record CompilationTimings(
    bool CacheHit,
    double SourceRead,
    double Parse,
    double Analyze,
    double Emit);

internal static class CompilationService
{
#if PICOGK_BROWSER
    // Async Main's PE entry is a generated blocking wrapper. Invoke the compiler-selected
    // method instead so the browser can await it without a synchronous runtime wait.
    private static CompiledEntryPoint DescribeEntryPoint(CSharpCompilation compilation)
    {
        var entry = compilation.GetEntryPoint(default)!;
        var names = new Stack<string>();
        for (var type = entry.ContainingType; type is not null; type = type.ContainingType)
            names.Push(type.MetadataName);
        var prefix = entry.ContainingNamespace.IsGlobalNamespace
            ? string.Empty : entry.ContainingNamespace.ToDisplayString() + ".";
        return new CompiledEntryPoint(prefix + string.Join("+", names), entry.MetadataName, entry.Parameters.Length != 0);
    }
#endif
    private const string CompilerContractVersion = "5";
    private const int MaximumSyntaxDepth = 512;
    private const int MaximumDiagnostics = 256;
    private static readonly object CacheLock = new();
    private sealed record CompilerEnvironment(ImmutableArray<MetadataReference> References, byte[] Identity);
#if PICOGK_BROWSER
    private const bool ConcurrentBuild = false;
    private static CompilerEnvironment? browserEnvironment;
    private static readonly Lazy<CompilerEnvironment> Environment = new(() =>
        browserEnvironment ?? throw new InvalidOperationException("Browser compiler references have not been initialized."));

    /// <summary>Install the verified browser reference set before any compilation in this worker.</summary>
    internal static void InitializeBrowser(IEnumerable<string> referencePaths, byte[] buildIdentity)
    {
        if (buildIdentity.Length != 32) throw new ArgumentException("A SHA-256 build identity is required.", nameof(buildIdentity));
        lock (CacheLock)
        {
            if (Environment.IsValueCreated || browserEnvironment is not null)
                throw new InvalidOperationException("Compiler inputs are immutable for the worker lifetime.");
            var references = referencePaths.Distinct(StringComparer.Ordinal)
                .Order(StringComparer.Ordinal)
                .Select(path => (MetadataReference)MetadataReference.CreateFromFile(path))
                .ToImmutableArray();
            if (references.IsEmpty) throw new ArgumentException("Browser compiler references are required.", nameof(referencePaths));
            browserEnvironment = new CompilerEnvironment(references, (byte[])buildIdentity.Clone());
        }
    }
#else
    private const bool ConcurrentBuild = true;
    private static readonly Lazy<CompilerEnvironment> Environment = new(() => new CompilerEnvironment(
        CreateReferences(AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") as string),
        SHA256.HashData(File.ReadAllBytes(typeof(global::PicoGK.Library).Assembly.Location))));
#endif
    /*
     * CH7: every compilation derives from this one, so they share its bound reference set: Roslyn reuses the
     * template's reference manager for added syntax trees instead of re-binding ~180 assemblies per compile.
     * The references, options and assembly name are exactly those a fresh `Create` would use.
     */
    private static readonly Lazy<CSharpCompilation> Template = new(() => CSharpCompilation.Create(
        "TauUserModel",
        [],
        Environment.Value.References,
        new CSharpCompilationOptions(
            OutputKind.ConsoleApplication,
            optimizationLevel: OptimizationLevel.Release,
            deterministic: true,
            allowUnsafe: false,
            concurrentBuild: ConcurrentBuild)));
    // ponytail: one slot each. Alternating entries in one worker re-select from the cached parse but
    // recompile; keep a slot per entry if that switch cost shows up in the build timings.
    private static (string Key, CompiledModel Model)? cachedCompilation;
    private static (string Key, IReadOnlyList<ProjectSource> Sources)? cachedProject;

    /// <summary>
    /// The project C# files an entry compiles with: its program and every helper. Other programs are
    /// independent models, so their top-level statements, <c>Params</c> and types never collide with it.
    /// </summary>
    internal static IReadOnlyList<string> SelectSources(string workspace, string entryPath) =>
        Select(ReadProject(workspace, Stopwatch.StartNew(), new Stopwatch()), entryPath)
            .Select(source => source.Path)
            .ToArray();

    internal static CompiledModel Compile(string workspace, string entryPath)
    {
        var sourceRead = Stopwatch.StartNew();
        var parse = new Stopwatch();
        var selected = Select(ReadProject(workspace, sourceRead, parse), entryPath);
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        digest.AppendData(Encoding.UTF8.GetBytes(CompilerContractVersion));
#if PICOGK_BROWSER
        /*
         * The generator decides which fields run as a tape, so its output is part of what a compilation is.
         * Its declared contract version changes whenever that decision can change, and its assembly is one
         * of the staged bundle files the host's manifest identity already covers.
         */
        digest.AppendData(Encoding.UTF8.GetBytes(SdfTapeGenerator.ContractVersion));
#endif
        digest.AppendData(Environment.Value.Identity);
        foreach (var source in selected)
        {
            AppendDigest(digest, Encoding.UTF8.GetBytes(source.Path));
            AppendDigest(digest, source.Content);
        }
        var cacheKey = Convert.ToHexString(digest.GetHashAndReset());
        lock (CacheLock)
        {
            if (cachedCompilation is { } cached && cached.Key == cacheKey)
            {
                return cached.Model with
                {
                    Timings = new CompilationTimings(
                        true,
                        sourceRead.Elapsed.TotalMilliseconds,
                        parse.Elapsed.TotalMilliseconds,
                        0,
                        0),
                };
            }
        }

        parse.Start();
        foreach (var source in selected)
        {
            AssertSyntaxDepth(source.Tree);
        }
        var trees = selected.Select(source => source.Tree).Prepend(ParseImplicitUsings()).ToArray();
        parse.Stop();

        /*
         * CH6: emit first and bind method bodies only once. A successful emit proves `GetDiagnostics` holds no
         * error, so only a failed emit asks for them, and the refusal keeps the previous order exactly: compilation
         * errors, then parameter analysis, then emit errors.
         */
        var emit = Stopwatch.StartNew();
        var compilation = Template.Value.AddSyntaxTrees(trees);
#if PICOGK_BROWSER
        /*
         * What an MSBuild author gets from an analyzer package reference, driven by hand: this host resolves
         * no analyzer assemblies from disk, so its one generator runs explicitly, over the same parse options
         * the author's own sources used. The generated registry is ordinary C# in the author's assembly, and
         * `ModelRunner` invokes it after load rather than relying on a static constructor.
         */
        _ = CSharpGeneratorDriver
            .Create([new SdfTapeGenerator().AsSourceGenerator()], parseOptions: AuthorParseOptions)
            .RunGeneratorsAndUpdateCompilation(compilation, out var generated, out var generatorDiagnostics);
        ThrowDiagnostics(generatorDiagnostics);
        compilation = (CSharpCompilation)generated;
#endif
        using var assembly = new MemoryStream();
        using var pdb = new MemoryStream();
        var emitted = compilation.Emit(assembly, pdbStream: pdb);
        emit.Stop();

        var analyze = Stopwatch.StartNew();
        if (!emitted.Success) ThrowDiagnostics(compilation.GetDiagnostics());
        var parameters = AnalyzeParameters(compilation)
            .OrderBy(parameter => parameter.Order ?? int.MaxValue)
            .ThenBy(parameter => parameter.Name, StringComparer.Ordinal)
            .ToArray();
        var defaults = parameters.ToDictionary(
            parameter => parameter.Name,
            parameter => (object?)parameter.DefaultValue,
            StringComparer.Ordinal);
        var properties = new Dictionary<string, object?>(StringComparer.Ordinal);
        foreach (var parameter in parameters)
        {
            properties.Add(parameter.Name, JsonSchemaFor(parameter));
        }
        analyze.Stop();
        ThrowDiagnostics(emitted.Diagnostics);
#if PICOGK_BROWSER
        /*
         * The browser runtime is trimmed. A model may name framework code it does not ship on a path that
         * never runs (a cache miss, a desktop-only branch), and Mono loads that code only when a method that
         * uses it first runs, so these are reported only if the run fails loading one of them.
         */
        var runtimeGaps = RuntimeGapIssues(compilation, RuntimeSurface.Find(
            assembly.ToArray(), RuntimeSurface.ResolveLoaded, RuntimeSurface.AssemblyLoads));
#endif

        var model = new CompiledModel(
#if PICOGK_BROWSER
            DescribeEntryPoint(compilation),
            runtimeGaps,
#endif
            assembly.ToArray(),
            pdb.ToArray(),
            parameters,
            defaults,
            new Dictionary<string, object?>
            {
                ["type"] = "object",
                ["properties"] = properties,
                ["additionalProperties"] = false,
            },
            new CompilationTimings(
                false,
                sourceRead.Elapsed.TotalMilliseconds,
                parse.Elapsed.TotalMilliseconds,
                analyze.Elapsed.TotalMilliseconds,
                emit.Elapsed.TotalMilliseconds));
        lock (CacheLock)
        {
            cachedCompilation = (cacheKey, model);
        }
        return model;
    }

    private static IReadOnlyList<ProjectSource> ReadProject(string workspace, Stopwatch sourceRead, Stopwatch parse)
    {
        var paths = Directory.GetFiles(workspace, "*.cs", SearchOption.AllDirectories)
            .Order(StringComparer.Ordinal)
            .ToArray();
        if (paths.Length == 0)
        {
            throw CompilationError("The PicoGK project contains no C# source files.");
        }
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var files = paths.Select(path =>
        {
            var relativePath = Path.GetRelativePath(workspace, path).Replace('\\', '/');
            var content = File.ReadAllBytes(path);
            AppendDigest(digest, Encoding.UTF8.GetBytes(relativePath));
            AppendDigest(digest, content);
            return (relativePath, content);
        }).ToArray();
        var projectKey = Convert.ToHexString(digest.GetHashAndReset());
        sourceRead.Stop();
        lock (CacheLock)
        {
            if (cachedProject is { } cached && cached.Key == projectKey)
            {
                return cached.Sources;
            }
        }

        // Every file is parsed to be classified, so a syntax error in another entry still leaves that
        // file a program and keeps it out of this compilation. Only compiled trees face the depth limit.
        parse.Start();
        var sources = files.Select(file => Classify(file.relativePath, file.content)).ToArray();
        parse.Stop();
        lock (CacheLock)
        {
            cachedProject = (projectKey, sources);
        }
        return sources;
    }

    private static ProjectSource Classify(string path, byte[] content)
    {
        var tree = CSharpSyntaxTree.ParseText(
            Encoding.UTF8.GetString(content),
            AuthorParseOptions,
            path,
            Encoding.UTF8);
        var root = tree.GetCompilationUnitRoot();
        // The C# entry-point candidates: static methods named Main. Roslyn itself diagnoses a
        // candidate whose signature cannot start a program.
        var mainMethods = root.DescendantNodes()
            .OfType<MethodDeclarationSyntax>()
            .Where(method => method.Identifier.ValueText == "Main" && method.Modifiers.Any(SyntaxKind.StaticKeyword))
            .ToArray();
        return new ProjectSource(path, content, tree, root.Members.OfType<GlobalStatementSyntax>().Any(), mainMethods);
    }

    private static IReadOnlyList<ProjectSource> Select(IReadOnlyList<ProjectSource> sources, string entryPath)
    {
        var entry = sources.FirstOrDefault(source => source.Path == entryPath)
            ?? throw new WorkerException(new Issue(
                "PicoGK entryPath must name a C# file inside the workspace.", "CS_TAU_PATH", "validation", "error"));
        var programs = sources.Where(source => source.IsProgram).ToArray();
        // A helper opened on its own still runs the project's one program, as a console project would.
        // With no program at all every file is a helper, and Roslyn names the syntax error or the
        // missing entry point (CS5001) itself.
        var program = entry.IsProgram ? entry : programs.Length == 1 ? programs[0] : null;
        if (program is null && programs.Length > 1)
        {
            throw EntryError(
                $"{entryPath} is a helper, and this project has several programs: {string.Join(", ", programs.Select(source => source.Path))}. Open the one to run.",
                new Location(entryPath, 1, 1));
        }
        if (program is { HasTopLevelStatements: false, MainMethods.Count: > 1 })
        {
            var lines = program.MainMethods.Select(method => method.GetLocation().GetLineSpan().StartLinePosition.Line + 1);
            throw EntryError(
                $"{program.Path} declares {program.MainMethods.Count} static Main methods (lines {string.Join(", ", lines)}). A program file needs exactly one entry point.",
                LocationOf(program.MainMethods[1]));
        }
        return sources.Where(source => ReferenceEquals(source, program) || !source.IsProgram).ToArray();
    }

    internal static IReadOnlyDictionary<string, object?> BindParameters(CompiledModel compiled, JsonElement supplied)
    {
        if (supplied.ValueKind != JsonValueKind.Object)
        {
            throw ParameterError("PicoGK parameters must be an object.");
        }
        var definitions = compiled.Parameters.ToDictionary(parameter => parameter.Name, StringComparer.Ordinal);
        var values = compiled.Parameters.ToDictionary(
            parameter => parameter.Name,
            parameter => (object?)parameter.DefaultValue,
            StringComparer.Ordinal);
        foreach (var property in supplied.EnumerateObject())
        {
            if (!definitions.TryGetValue(property.Name, out var definition))
            {
                throw ParameterError($"Unknown PicoGK parameter '{property.Name}'.");
            }
            var value = ReadJsonValue(property.Value, definition);
            if (definition.Minimum is not null && Convert.ToDouble(value) < definition.Minimum ||
                definition.Maximum is not null && Convert.ToDouble(value) > definition.Maximum)
            {
                throw ParameterError($"PicoGK parameter '{property.Name}' is outside its Range.");
            }
            values[property.Name] = value;
        }
        return values;
    }

    private static IReadOnlyList<ParameterDefinition> AnalyzeParameters(CSharpCompilation compilation)
    {
        var parameterType = compilation.GetTypeByMetadataName("Params");
        if (parameterType is null || !parameterType.IsStatic || parameterType.DeclaredAccessibility != Accessibility.Public)
        {
            return [];
        }
        var constructor = parameterType.StaticConstructors.FirstOrDefault(value => !value.IsImplicitlyDeclared);
        if (constructor is not null)
        {
            throw ParameterError(
                "The PicoGK Params class cannot define an explicit static constructor.",
                constructor.DeclaringSyntaxReferences[0].GetSyntax());
        }
        return parameterType.GetMembers()
            .OfType<IPropertySymbol>()
            .Where(property => property.DeclaredAccessibility == Accessibility.Public)
            .Select(property => AnalyzeParameter(property, compilation))
            .ToArray();
    }

    private static ParameterDefinition AnalyzeParameter(IPropertySymbol property, CSharpCompilation compilation)
    {
        var declaration = (PropertyDeclarationSyntax)property.DeclaringSyntaxReferences[0].GetSyntax();
        var isAutoProperty = declaration.AccessorList?.Accessors.All(
            accessor => accessor.Body is null && accessor.ExpressionBody is null) == true;
        if (property.GetMethod?.DeclaredAccessibility != Accessibility.Public ||
            property.SetMethod?.DeclaredAccessibility != Accessibility.Public || !isAutoProperty)
        {
            throw ParameterError($"Parameter '{property.Name}' must be a public static readable and writable auto-property.", declaration);
        }
        if (declaration.Initializer is null)
        {
            throw ParameterError($"Parameter '{property.Name}' requires a non-null compile-time constant default.", declaration);
        }

        var projectEnum = property.Type.TypeKind == TypeKind.Enum &&
            SymbolEqualityComparer.Default.Equals(property.Type.ContainingAssembly, compilation.Assembly);
        var kind = property.Type.SpecialType switch
        {
            SpecialType.System_Boolean => ParameterKind.Boolean,
            SpecialType.System_Int32 => ParameterKind.Integer,
            SpecialType.System_Single => ParameterKind.Single,
            SpecialType.System_Double => ParameterKind.Double,
            SpecialType.System_String => ParameterKind.String,
            _ when projectEnum => ParameterKind.Enum,
            _ => (ParameterKind?)null,
        };
        if (kind is null)
        {
            throw ParameterError($"Parameter '{property.Name}' uses unsupported type '{property.Type.ToDisplayString()}'.", declaration.Type);
        }
        var constant = compilation.GetSemanticModel(declaration.SyntaxTree).GetConstantValue(declaration.Initializer.Value);
        if (!constant.HasValue || constant.Value is null)
        {
            throw ParameterError($"Parameter '{property.Name}' requires a non-null compile-time constant default.", declaration.Initializer);
        }

        double? minimum = null;
        double? maximum = null;
        string? title = null;
        string? description = null;
        int? order = null;
        foreach (var attribute in property.GetAttributes())
        {
            if (attribute.AttributeClass!.ToDisplayString() == typeof(RangeAttribute).FullName)
            {
                if (kind is not (ParameterKind.Integer or ParameterKind.Single or ParameterKind.Double))
                {
                    throw ParameterError($"Range on '{property.Name}' requires a numeric parameter.", declaration);
                }
                if (attribute.ConstructorArguments.Length != 2)
                {
                    throw ParameterError($"Range on '{property.Name}' is invalid.", declaration);
                }
                minimum = Convert.ToDouble(attribute.ConstructorArguments[0].Value);
                maximum = Convert.ToDouble(attribute.ConstructorArguments[1].Value);
            }
            if (attribute.AttributeClass!.ToDisplayString() == typeof(DisplayAttribute).FullName)
            {
                foreach (var argument in attribute.NamedArguments)
                {
                    title = argument.Key == nameof(DisplayAttribute.Name) ? argument.Value.Value as string : title;
                    description = argument.Key == nameof(DisplayAttribute.Description) ? argument.Value.Value as string : description;
                    order = argument.Key == nameof(DisplayAttribute.Order) && argument.Value.Value is int displayOrder
                        ? displayOrder
                        : order;
                }
            }
        }
        if (minimum is not null && maximum is not null &&
            (!double.IsFinite(minimum.Value) || !double.IsFinite(maximum.Value) || minimum > maximum))
        {
            throw ParameterError($"Range on '{property.Name}' is invalid.", declaration);
        }
        if (kind is ParameterKind.Integer or ParameterKind.Single or ParameterKind.Double)
        {
            var numericDefault = Convert.ToDouble(constant.Value);
            if (!double.IsFinite(numericDefault) || minimum is not null && numericDefault < minimum ||
                maximum is not null && numericDefault > maximum)
            {
                throw ParameterError($"Default for '{property.Name}' violates its numeric range.", declaration.Initializer);
            }
        }

        IReadOnlyList<string>? enumValues = null;
        object defaultValue = constant.Value;
        if (kind == ParameterKind.Enum)
        {
            var members = ((INamedTypeSymbol)property.Type).GetMembers()
                .OfType<IFieldSymbol>()
                .Where(field => field.HasConstantValue)
                .ToArray();
            enumValues = members.Select(field => field.Name).ToArray();
            var defaultMember = members.FirstOrDefault(field => Equals(field.ConstantValue, constant.Value));
            if (defaultMember is null)
            {
                throw ParameterError($"Default for '{property.Name}' must name a declared enum member.", declaration.Initializer);
            }
            defaultValue = defaultMember.Name;
        }
        return new ParameterDefinition(
            property.Name,
            kind.Value,
            defaultValue,
            minimum,
            maximum,
            title,
            description,
            order,
            enumValues);
    }

    private static IReadOnlyDictionary<string, object?> JsonSchemaFor(ParameterDefinition parameter)
    {
        var schema = new Dictionary<string, object?>
        {
            ["type"] = parameter.Kind switch
            {
                ParameterKind.Boolean => "boolean",
                ParameterKind.Integer => "integer",
                ParameterKind.Single or ParameterKind.Double => "number",
                _ => "string",
            },
            ["default"] = parameter.DefaultValue,
        };
        if (parameter.Minimum is not null) schema["minimum"] = parameter.Minimum;
        if (parameter.Maximum is not null) schema["maximum"] = parameter.Maximum;
        if (parameter.Title is not null) schema["title"] = parameter.Title;
        if (parameter.Description is not null) schema["description"] = parameter.Description;
        if (parameter.EnumValues is not null) schema["enum"] = parameter.EnumValues;
        return schema;
    }

    private static object ReadJsonValue(JsonElement value, ParameterDefinition definition)
    {
        if (definition.Kind == ParameterKind.Enum)
        {
            var name = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
            if (name is null || !definition.EnumValues!.Contains(name, StringComparer.Ordinal))
            {
                throw ParameterError($"Invalid enum value for PicoGK parameter '{definition.Name}'.");
            }
            return name;
        }
        return definition.Kind switch
        {
            ParameterKind.Boolean when value.ValueKind is JsonValueKind.True or JsonValueKind.False => value.GetBoolean(),
            ParameterKind.Integer when value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var integer) => integer,
            ParameterKind.Single when value.ValueKind == JsonValueKind.Number && value.TryGetSingle(out var single) && float.IsFinite(single) => single,
            ParameterKind.Double when value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var number) && double.IsFinite(number) => number,
            ParameterKind.String when value.ValueKind == JsonValueKind.String => value.GetString()!,
            _ => throw ParameterError($"Invalid value for PicoGK parameter '{definition.Name}'."),
        };
    }

    internal static ImmutableArray<MetadataReference> CreateReferences(string? trusted)
    {
        if (trusted is null)
        {
            throw new InvalidOperationException("CoreCLR did not expose trusted platform assemblies.");
        }
        return trusted.Split(Path.PathSeparator)
            .Append(typeof(global::PicoGK.Library).Assembly.Location)
            .Distinct(StringComparer.Ordinal)
            .Select(path => (MetadataReference)MetadataReference.CreateFromFile(path))
            .ToImmutableArray();
    }

    private static void AppendDigest(IncrementalHash digest, byte[] value)
    {
        Span<byte> length = stackalloc byte[sizeof(int)];
        BinaryPrimitives.WriteInt32LittleEndian(length, value.Length);
        digest.AppendData(length);
        digest.AppendData(value);
    }

    /// <summary>
    /// Refuses a tree with a node deeper than <see cref="MaximumSyntaxDepth"/> ancestors, counting through
    /// structured trivia as <c>Ancestors()</c> does. CH8: one walk that carries each node's depth, instead of
    /// counting every node's ancestors again.
    /// </summary>
    internal static void AssertSyntaxDepth(SyntaxTree tree)
    {
        var root = tree.GetRoot();
        var pending = new Stack<(SyntaxNode Node, int Depth)>();
        pending.Push((root, 0));
        while (pending.TryPop(out var item))
        {
            if (item.Depth > MaximumSyntaxDepth)
            {
                throw CompilationError($"C# syntax exceeds the maximum depth of {MaximumSyntaxDepth}.", root);
            }
            foreach (var child in item.Node.ChildNodesAndTokens())
            {
                if (child.AsNode() is { } node)
                {
                    pending.Push((node, item.Depth + 1));
                    continue;
                }
                var token = child.AsToken();
                if (!token.HasStructuredTrivia) continue;
                // A structured trivia node's ancestors are the token's parent and that parent's ancestors.
                foreach (var trivia in token.LeadingTrivia.Concat(token.TrailingTrivia))
                {
                    if (trivia.GetStructure() is { } structure) pending.Push((structure, item.Depth + 1));
                }
            }
        }
    }

    /// <summary>One parse configuration for the author's sources, the implicit usings and generated code.</summary>
    private static readonly CSharpParseOptions AuthorParseOptions = new(LanguageVersion.Latest);

    private static SyntaxTree ParseImplicitUsings() => CSharpSyntaxTree.ParseText(
        """
        global using global::System;
        global using global::System.Collections.Generic;
        global using global::System.IO;
        global using global::System.Linq;
        global using global::System.Net.Http;
        global using global::System.Threading;
        global using global::System.Threading.Tasks;
        """,
        AuthorParseOptions,
        "<TauImplicitUsings>.g.cs",
        Encoding.UTF8);

    private static void ThrowDiagnostics(IEnumerable<Diagnostic> diagnostics)
    {
        var issues = diagnostics
            .Where(diagnostic => diagnostic.Severity == DiagnosticSeverity.Error)
            .Take(MaximumDiagnostics)
            .Select(ToIssue)
            .ToArray();
        if (issues.Length > 0)
        {
            throw new WorkerException(issues);
        }
    }

    /// <summary>
    /// Describe each framework API the compiled model names that this runtime lacks, at the first author
    /// syntax that uses it. Collection expressions that build a <c>List&lt;T&gt;</c> name
    /// <c>CollectionsMarshal</c> without any author syntax for it, so those point at the expression.
    /// </summary>
    internal static RuntimeGapIssue[] RuntimeGapIssues(CSharpCompilation compilation, IReadOnlyList<RuntimeGap> gaps)
    {
        var issues = new List<RuntimeGapIssue>();
        foreach (var gap in gaps.Take(MaximumDiagnostics))
        {
            var api = gap.Member is null ? gap.Type : $"{gap.Type}.{gap.Member}";
            var reason = gap.AssemblyMissing
                ? $"the browser runtime does not include the '{gap.Assembly}' assembly"
                : $"the browser runtime's '{gap.Assembly}' does not include it";
            var site = FindRuntimeGapSite(compilation, gap);
            var hint = site.Hint ?? " Use another API, or build this model in Tau Desktop.";
            issues.Add(new RuntimeGapIssue(gap, new Issue(
                $"'{api.Replace('+', '.')}' is not available in the browser: {reason}.{hint}",
                "CS_TAU_BROWSER_API",
                "validation",
                "error",
                site.Node is null ? null : LocationOf(site.Node))));
        }
        return [.. issues];
    }

    private static (SyntaxNode? Node, string? Hint) FindRuntimeGapSite(CSharpCompilation compilation, RuntimeGap gap)
    {
        var compilerOnly = gap.Type == "System.Runtime.InteropServices.CollectionsMarshal";
        foreach (var tree in compilation.SyntaxTrees)
        {
            if (string.IsNullOrEmpty(tree.FilePath) || tree.FilePath.StartsWith('<')) continue;
            var model = compilation.GetSemanticModel(tree);
            foreach (var node in tree.GetRoot().DescendantNodes())
            {
                if (compilerOnly && node is CollectionExpressionSyntax
                    && model.GetTypeInfo(node).ConvertedType is INamedTypeSymbol { MetadataName: "List`1" } list
                    && list.ContainingNamespace.ToDisplayString() == "System.Collections.Generic")
                {
                    return (node, " A collection expression '[...]' that builds a List<T> uses it; write 'new List<T> { ... }' instead.");
                }
                // A name binds to a type or member; `new T(...)` binds to the constructor it calls.
                if (node is not (SimpleNameSyntax or BaseObjectCreationExpressionSyntax)
                    || model.GetSymbolInfo(node).Symbol is not { } symbol) continue;
                var type = symbol as INamedTypeSymbol ?? symbol.ContainingType;
                if (type is null || MetadataNameOf(type.OriginalDefinition) != gap.Type) continue;
                if (gap.Member is null || symbol.MetadataName == gap.Member) return (node, null);
            }
        }
        return (null, null);
    }

    private static string MetadataNameOf(INamedTypeSymbol type)
    {
        var name = type.MetadataName;
        for (var outer = type.ContainingType; outer is not null; outer = outer.ContainingType)
            name = $"{outer.MetadataName}+{name}";
        return type.ContainingNamespace.IsGlobalNamespace ? name : $"{type.ContainingNamespace.ToDisplayString()}.{name}";
    }

    private static Issue ToIssue(Diagnostic diagnostic)
    {
        Location? location = null;
        if (diagnostic.Location.IsInSource)
        {
            var span = diagnostic.Location.GetLineSpan();
            location = new Location(span.Path, span.StartLinePosition.Line + 1, span.StartLinePosition.Character + 1);
        }
        return new Issue(diagnostic.GetMessage(), diagnostic.Id, "syntax", "error", location);
    }

    private static WorkerException CompilationError(string message, SyntaxNode? node = null) =>
        new(new Issue(message, "CS_TAU_COMPILATION", "validation", "error", node is null ? null : LocationOf(node)));

    private static WorkerException EntryError(string message, Location location) =>
        new(new Issue(message, "CS_TAU_ENTRY", "validation", "error", location));

    private static Location LocationOf(SyntaxNode node)
    {
        var span = node.GetLocation().GetLineSpan();
        return new Location(span.Path, span.StartLinePosition.Line + 1, span.StartLinePosition.Character + 1);
    }

    private static WorkerException ParameterError(string message, SyntaxNode? node = null) =>
        new(new Issue(message, "CS_TAU_PARAMETERS", "validation", "error", node is null ? null : LocationOf(node)));
}
