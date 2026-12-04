using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;
using PicoGK;
using Xunit;
namespace Tau.PicoGK.Worker.Tests;
public sealed partial class WorkerTests
{
    // A run that admits every operation, so each lookup site stores a record a later run can hydrate.
    private static TauComputeRunOptions LookupOptions()=>new(1,268435456,268435456,4096,0,TauComputeActionKeys.FromFragments(LazyProducerCanonical,LazyEnvironmentCanonical,
        JsonSerializer.SerializeToElement(JsonNode.Parse(LazyProducerCanonical)),JsonSerializer.SerializeToElement(JsonNode.Parse(LazyEnvironmentCanonical))),()=>true,
        TauComputeActionKeys.IdentityCharge(LazyProducerCanonical,LazyEnvironmentCanonical));
    // A comparison (EvaluateBoolean), a boolean mutation (MutateVoxels), a rendered mesh (MutatePrimitive) and a VDB file
    // load (EvaluateFile): the four sites where a lazily decoded record is applied.
    private static (bool Equal,(float,BBox3) Union,(float,BBox3) Rendered,(float,BBox3) Loaded) LookupProgram(Library library,string vdb)
    {
        using var left=Voxels.voxSphere(library,Vector3.Zero,8f);using var right=Voxels.voxSphere(library,Vector3.UnitX*4,8f);
        var equal=left.bIsEqual(right);
        left.BoolAdd(right);left.CalculateProperties(out var unionVolume,out var union);
        using var shell=new Mesh(right);using var target=Voxels.voxSphere(library,Vector3.UnitY*20,4f);
        target.RenderMesh(shell);target.CalculateProperties(out var renderedVolume,out var rendered);
        using var file=new OpenVdbFile(library,vdb);using var loaded=file.voxGet("Shell");loaded.CalculateProperties(out var loadedVolume,out var loadedBounds);
        return(equal,(unionVolume,union),(renderedVolume,rendered),(loadedVolume,loadedBounds));
    }
    private static string LookupOperation(TauComputeWarmRecord record)=>JsonNode.Parse(record.Action)!["operation"]!.GetValue<string>();

    [Fact]
    public void HydratedRecordsAreDecodedAndAppliedAtEveryLookupSite()
    {
        var vdb=Path.Combine(root,"lookup.vdb");
        using(var library=new Library(.5f)){
            using var sphere=Voxels.voxSphere(library,Vector3.UnitZ*30,6f);using var output=new OpenVdbFile(library);output.nAdd(sphere,"Shell");output.SaveToFile(vdb);
        }
        // The native answer, with no compute reuse.
        (bool,(float,BBox3),(float,BBox3),(float,BBox3)) reference;
        using(var library=new Library(.5f))reference=LookupProgram(library,vdb);
        TauComputeWarmRecord[] records;
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,LookupOptions());library.TauComputeReuse=run;
            Assert.Equal(reference,LookupProgram(library,vdb));
            records=run.EncodeSuccessful().Select(record=>new TauComputeWarmRecord(record.Action,record.ActionDigest,record.ContentDigest,record.Bytes,record.NativeBytes,record.Codec)).ToArray();
            library.TauComputeReuse=null;
        }
        Assert.Equal(new[]{"mesh.capture","vdb.asset","voxels.render-mesh","voxels.sign-equal","voxels.sphere","voxels.union"},records.Select(LookupOperation).Distinct().Order());
        // Every record is hydrated without a decode; each site's first lookup validates and decodes its record, then applies it.
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,LookupOptions());run.Hydrate(records);library.TauComputeReuse=run;
            Assert.Equal((long)records.Length,run.Hydrated);Assert.Equal(0L,run.Materialized);
            Assert.Equal(reference,LookupProgram(library,vdb));
            Assert.Equal((long)records.Length,run.Hits);
            // The bool and file records are read, not decoded into a prototype, so only the six grid and mesh records count as materialized.
            Assert.Equal((long)records.Length-2,run.Materialized);Assert.Equal(2L,run.Applied);Assert.Equal(0L,run.Bypasses);
            library.TauComputeReuse=null;
        }
        // A mutation record that fails validation, and one whose verified body fails to decode, are dropped on lookup: each
        // mutation then runs natively and leaves its target exactly as the native path does, and the other sites still hit.
        var corrupt=records.Select(record=>LookupOperation(record) switch{
            "voxels.union"=>record with{ContentDigest="sha256:"+new string('0',64)},
            "voxels.render-mesh"=>record with{Verified=new(record.Bytes.AsMemory(64,32),record.NativeBytes)},
            _=>record}).ToArray();
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,LookupOptions());run.Hydrate(corrupt);library.TauComputeReuse=run;
            Assert.Equal(reference,LookupProgram(library,vdb));
            Assert.Equal(0L,run.Applied);Assert.Equal(2L,run.Bypasses);Assert.Equal((long)records.Length-2,run.Hits);
            library.TauComputeReuse=null;
        }
    }
}
