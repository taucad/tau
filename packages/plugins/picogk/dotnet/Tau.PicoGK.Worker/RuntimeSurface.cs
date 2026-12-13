using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;

namespace Tau.PicoGK.Worker;

/// <summary>
/// One framework type or member a compiled model names that the running runtime does not hold.
/// <see cref="Member"/> is null when the type itself, or its whole assembly, is missing.
/// </summary>
internal sealed record RuntimeGap(string Assembly, string Type, string? Member, bool AssemblyMissing);

/// <summary>
/// Checks a compiled model against the runtime it is about to run on. The browser host compiles
/// against the full framework reference pack but ships a trimmed runtime, so a model can compile
/// cleanly and still name an assembly, type or member the trimmer removed; the runtime then fails
/// with "Could not load file or assembly" or a missing-member error part way through a build.
/// Reading the emitted metadata at compile time lets that failure, if the run reaches it, name the API at the
/// line that uses it.
/// </summary>
internal static class RuntimeSurface
{
    /// <summary>
    /// The gaps a failed run reached: <paramref name="error"/>, or an exception it wraps, is the runtime failing
    /// to load one of their assemblies, types or members. Empty when the failure is anything else, including a
    /// model's own missing file, so that error is reported as it is.
    /// </summary>
    internal static IReadOnlyList<T> Reached<T>(Exception error, IReadOnlyList<T> gaps, Func<T, RuntimeGap> gapOf)
    {
        for (Exception? current = error; current is not null; current = current.InnerException)
        {
            switch (current)
            {
                case FileNotFoundException or FileLoadException:
                    var file = current is FileNotFoundException notFound ? notFound.FileName : ((FileLoadException)current).FileName;
                    var name = file?.Split(',')[0].Trim();
                    var assemblies = gaps.Where(gap => gapOf(gap).AssemblyMissing && gapOf(gap).Assembly == name).ToArray();
                    if (assemblies.Length > 0) return assemblies;
                    break;
                case TypeLoadException typeLoad:
                    var types = gaps.Where(gap => gapOf(gap).Type == typeLoad.TypeName
                        || typeLoad.Message.Contains(gapOf(gap).Type.Replace('+', '.'), StringComparison.Ordinal)).ToArray();
                    if (types.Length > 0) return types;
                    break;
                case MissingMemberException missing:
                    var members = gaps.Where(gap => gapOf(gap).Member is { } member
                        && missing.Message.Contains($"{gapOf(gap).Type.Replace('+', '.')}.{member}", StringComparison.Ordinal)).ToArray();
                    if (members.Length > 0) return members;
                    break;
            }
        }
        return [];
    }

    // The runtime binds a member reference against its parent type and that type's bases, so this does too.
    private const BindingFlags Members =
        BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance | BindingFlags.FlattenHierarchy;
    private const string Observes = "This check observes which types and members the trimmer kept; a trimmed one is the answer, not a fault.";

    /// <summary>
    /// Resolves a type by its defining assembly's simple name and its reflection name (nested types
    /// joined with <c>+</c>), or returns null when this runtime cannot load it.
    /// </summary>
    [UnconditionalSuppressMessage("Trimming", "IL2057", Justification = Observes)]
    internal static Type? ResolveLoaded(string assembly, string type) =>
        Type.GetType($"{type}, {assembly}", throwOnError: false);

    /// <summary>Whether this runtime can load an assembly by its simple name.</summary>
    internal static bool AssemblyLoads(string assembly)
    {
        try
        {
            _ = Assembly.Load(new AssemblyName(assembly));
            return true;
        }
        catch (IOException)
        {
            return false;
        }
    }

    /// <summary>
    /// Every framework type and member reference in <paramref name="image"/> that does not resolve.
    /// Only references into other assemblies are checked; the model's own types are its own.
    /// </summary>
    internal static IReadOnlyList<RuntimeGap> Find(
        byte[] image,
        Func<string, string, Type?> resolveType,
        Func<string, bool> assemblyLoads)
    {
        using var pe = new PEReader(new MemoryStream(image, writable: false));
        var metadata = pe.GetMetadataReader();
        var gaps = new List<RuntimeGap>();
        var seen = new HashSet<(string, string, string?)>();
        var assemblies = new Dictionary<string, bool>(StringComparer.Ordinal);
        var types = new Dictionary<TypeReferenceHandle, Type?>();

        void Add(RuntimeGap gap)
        {
            if (seen.Add((gap.Assembly, gap.Type, gap.Member))) gaps.Add(gap);
        }

        Type? Resolve(TypeReferenceHandle handle)
        {
            if (types.TryGetValue(handle, out var known)) return known;
            Type? resolved = null;
            if (Describe(metadata, handle) is var (assembly, name))
            {
                if (!assemblies.TryGetValue(assembly, out var loads))
                    assemblies[assembly] = loads = assemblyLoads(assembly);
                if (!loads)
                    Add(new RuntimeGap(assembly, name, null, AssemblyMissing: true));
                else if ((resolved = resolveType(assembly, name)) is null)
                    Add(new RuntimeGap(assembly, name, null, AssemblyMissing: false));
            }
            types[handle] = resolved;
            return resolved;
        }

        foreach (var handle in metadata.TypeReferences) Resolve(handle);
        foreach (var handle in metadata.MemberReferences)
        {
            var reference = metadata.GetMemberReference(handle);
            var parent = ParentType(metadata, reference.Parent);
            if (parent.IsNil || Resolve(parent) is not { } type) continue;
            var name = metadata.GetString(reference.Name);
            if (!HasMember(type, name, metadata.GetBlobReader(reference.Signature)))
            {
                var (assembly, typeName) = Describe(metadata, parent)!.Value;
                Add(new RuntimeGap(assembly, typeName, name, AssemblyMissing: false));
            }
        }
        return gaps;
    }

    [UnconditionalSuppressMessage("Trimming", "IL2070", Justification = Observes)]
    private static bool HasMember(Type type, string name, BlobReader signature)
    {
        // A member reference's signature is a field's or a method's.
        var header = signature.ReadSignatureHeader();
        if (header.Kind == SignatureKind.Field) return type.GetField(name, Members) is not null;
        if (header.IsGeneric) signature.ReadCompressedInteger();
        var count = signature.ReadCompressedInteger();
        IEnumerable<MethodBase> candidates = name == ".ctor"
            ? type.GetConstructors(Members)
            : type.GetMethods(Members).Where(method => method.Name == name);
        return candidates.Any(method => method.GetParameters().Length == count);
    }

    private static TypeReferenceHandle ParentType(MetadataReader metadata, EntityHandle parent)
    {
        if (parent.Kind == HandleKind.TypeReference) return (TypeReferenceHandle)parent;
        if (parent.Kind != HandleKind.TypeSpecification) return default;
        // A member of a constructed generic type: its parent is the generic definition it instantiates.
        var blob = metadata.GetBlobReader(metadata.GetTypeSpecification((TypeSpecificationHandle)parent).Signature);
        if (blob.ReadSignatureTypeCode() != SignatureTypeCode.GenericTypeInstance) return default;
        blob.ReadSignatureTypeCode();
        var definition = blob.ReadTypeHandle();
        return definition.Kind == HandleKind.TypeReference ? (TypeReferenceHandle)definition : default;
    }

    /// <summary>The defining assembly and reflection name of a type reference into another assembly.</summary>
    private static (string Assembly, string Name)? Describe(MetadataReader metadata, TypeReferenceHandle handle)
    {
        var reference = metadata.GetTypeReference(handle);
        var name = metadata.GetString(reference.Name);
        while (reference.ResolutionScope.Kind == HandleKind.TypeReference)
        {
            reference = metadata.GetTypeReference((TypeReferenceHandle)reference.ResolutionScope);
            name = $"{metadata.GetString(reference.Name)}+{name}";
        }
        // A type in another module of the model's own assembly is the model's own.
        if (reference.ResolutionScope.Kind != HandleKind.AssemblyReference) return null;
        var scope = metadata.GetAssemblyReference((AssemblyReferenceHandle)reference.ResolutionScope);
        var space = metadata.GetString(reference.Namespace);
        return (metadata.GetString(scope.Name), space.Length == 0 ? name : $"{space}.{name}");
    }
}
