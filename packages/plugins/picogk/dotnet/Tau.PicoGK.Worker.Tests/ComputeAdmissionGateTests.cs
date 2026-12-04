using System.Numerics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using PicoGK;
using Xunit;
namespace Tau.PicoGK.Worker.Tests;
public sealed partial class WorkerTests
{
    // A run whose admission floor is `floor` milliseconds: 0 admits every operation, a large floor admits none.
    private static TauComputeRunOptions GateOptions(double floor)=>new(1,268435456,268435456,4096,floor,TauComputeActionKeys.FromFragments(LazyProducerCanonical,LazyEnvironmentCanonical,
        JsonSerializer.SerializeToElement(JsonNode.Parse(LazyProducerCanonical)),JsonSerializer.SerializeToElement(JsonNode.Parse(LazyEnvironmentCanonical))),()=>true,
        TauComputeActionKeys.IdentityCharge(LazyProducerCanonical,LazyEnvironmentCanonical));
    private const double GateNever=1e12;
    // An author mesh has no lineage, so keying an operation on it serializes and hashes its content.
    private static Mesh GateMesh(Library library)
    {
        var mesh=new Mesh(library);mesh.nAddTriangle(Vector3.Zero,Vector3.UnitX,Vector3.UnitY);mesh.nAddTriangle(Vector3.Zero,Vector3.UnitY,Vector3.UnitZ);return mesh;
    }
    private static Vector3[] GateVertices(Mesh mesh)=>Enumerable.Range(0,mesh.nVertexCount()).Select(mesh.vecVertexAt).ToArray();
    private static readonly Matrix4x4 GateMove=Matrix4x4.CreateTranslation(1,2,3);
    private static Vector3[] GateReference()
    {
        using var library=new Library(.5f);using var mesh=GateMesh(library);using var moved=mesh.mshCreateTransformed(GateMove);return GateVertices(moved);
    }

    [Fact]
    public void OperationBelowTheFloorWithNoResidentRecordIsNeitherDigestedNorAdmitted()
    {
        var reference=GateReference();
        using var library=new Library(.5f);using var run=new TauComputeRun(library,GateOptions(GateNever));library.TauComputeReuse=run;
        using(var mesh=GateMesh(library)){
            using var moved=mesh.mshCreateTransformed(GateMove);Assert.Equal(reference,GateVertices(moved));
            // The author mesh has no lineage, so the transform is left unkeyed: its input is never serialized or hashed.
            Assert.Equal(0L,run.InputDigests);Assert.Equal(1L,run.Unkeyed);Assert.Equal(0L,run.Bypasses);Assert.Equal(0L,run.Captures);
        }
        // A cheap operation over inputs with lineage is still keyed, from lineage alone, so its consumers keep an action identity.
        using(var sphere=Voxels.voxSphere(library,Vector3.Zero,8f))using(var grown=sphere.voxOffset(1f)){
            Assert.Equal(0L,run.InputDigests);Assert.Equal(1L,run.Unkeyed);Assert.Equal(0L,run.Captures);
        }
        Assert.Empty(run.EncodeSuccessful());library.TauComputeReuse=null;
    }

    [Fact]
    public void OperationReachingTheFloorIsKeyedAfterItRunsUnderTheKeyALookupUses()
    {
        var reference=GateReference();
        using var library=new Library(.5f);using var run=new TauComputeRun(library,GateOptions(0));library.TauComputeReuse=run;
        using var mesh=GateMesh(library);
        // The first transform runs before it is keyed (no record names it yet), then is digested and admitted.
        using(var moved=mesh.mshCreateTransformed(GateMove)){Assert.Equal(reference,GateVertices(moved));}
        Assert.Equal(1L,run.InputDigests);Assert.Equal(1L,run.Captures);Assert.Equal(0L,run.Hits);Assert.Equal(0L,run.Unkeyed);
        // Now a record names the operation, so the next transform is keyed first and hits that record: the keys are equal.
        using(var again=mesh.mshCreateTransformed(GateMove)){Assert.Equal(reference,GateVertices(again));}
        Assert.Equal(1L,run.Hits);Assert.Equal(1L,run.InputDigests);
        library.TauComputeReuse=null;
    }

    [Theory]
    [InlineData(0,0L,3L)]
    [InlineData(GateNever,1L,2L)]
    public void DeferredOperationWhoseInputChangesWhileItRunsIsNotKeyed(double floor,long unkeyed,long bypasses)
    {
        using var library=new Library(.5f);using var run=new TauComputeRun(library,GateOptions(floor));library.TauComputeReuse=run;
        using var source=Voxels.voxSphere(library,Vector3.Zero,8f);using var other=Voxels.voxSphere(library,Vector3.UnitX*4,8f);
        var before=(run.Unkeyed,run.Bypasses,run.Captures);
        // The nested union and empty grid are bypassed (two counts); the evaluation then sees its input changed and is not keyed,
        // which reaching the floor counts as a bypass and below the floor as unkeyed.
        using var output=run.EvaluateVoxels(new("test.changing","{}"),new[]{source},()=>{source.BoolAdd(other);return new Voxels(library);});
        Assert.Equal((before.Unkeyed+unkeyed,before.Bypasses+bypasses,before.Captures),(run.Unkeyed,run.Bypasses,run.Captures));
        library.TauComputeReuse=null;
    }

    [Fact]
    public void LayoutWithNoRecordOfItsShapeIsDigestedOnlyWhenItReachesTheFloor()
    {
        var call=new TauComputeCall("mesh.normals",ComputeLayoutCodec.Arguments(Matrix4x4.Identity,Matrix4x4.Identity));
        float[] input={0,0,0,1,0,0,0,1,0,0,0,1};uint[] topology={0,1,2,0,3,1};var digests=0;
        string Source(){digests++;return ComputeLayoutCodec.Digest(input,topology);}
        using var library=new Library(1);using var run=new TauComputeRun(library,GateOptions(1));
        Assert.Null(run.LookupLayout(call,topology.Length,Source,out var ticket));Assert.NotNull(ticket);Assert.Equal(0,digests);
        var positions=input.ToArray();var indices=topology.ToArray();var normals=ModelRunner.VertexNormals(ref positions,ref indices,out var sources,out var stability);
        var layout=ComputeLayoutCodec.Encode(new(new("mesh","triangles","mesh",new float[]{1,0,0},0,.5f,positions,normals,indices),sources,stability),1_000_000);
        // Below the floor the layout is not admitted, so its source is never digested.
        run.AdmitLayout(ticket!.Value,layout,.5);Assert.Equal(0,digests);Assert.Equal(0L,run.Encodes);
        run.AdmitLayout(ticket!.Value,layout,2);Assert.Equal(1,digests);Assert.Equal(1L,run.Encodes);
        // A record of this name and index count is now resident: a lookup of that shape digests its source and hits.
        Assert.NotNull(run.LookupLayout(call,topology.Length,Source,out _));Assert.Equal(2,digests);
        // A source with another index count cannot match that record and is not digested.
        Assert.Null(run.LookupLayout(call,9,Source,out _));Assert.Equal(2,digests);
    }

    [Fact]
    public void HydratedRecordsAreNamedByTheirOperationAndArgumentsEvenWhenMalformed()
    {
        var cold=LazyCold(new ComputeWorkerResidency());
        using var result=JsonDocument.Parse(cold.Result.ToJsonString());
        var records=result.RootElement.GetProperty("records").EnumerateArray().Select(record=>new TauComputeWarmRecord(record.GetProperty("canonicalAction").GetString()!,record.GetProperty("actionDigest").GetString()!,
            record.GetProperty("contentDigest").GetString()!,cold.Files.Single(file=>file.Name==record.GetProperty("filename").GetString()).Bytes,record.GetProperty("nativeBytes").GetUInt64(),
            record.GetProperty("action").GetProperty("codec").GetProperty("id").GetString()!)).ToArray();
        var options=GateOptions(GateNever);
        // Preloaded records name their operations and arguments, so the warm sphere-and-offset program is keyed first and hits both.
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,options);run.Hydrate(records);library.TauComputeReuse=run;
            Assert.Equal(cold.Offset,LazySphere(library,true));Assert.Equal(2L,run.Hits);Assert.Equal(0L,run.Unkeyed);
            library.TauComputeReuse=null;
        }
        // An action that is not an object, not JSON, or has no string operation or no arguments names nothing a lookup uses;
        // such a record is registered, never looked up, and the program runs natively with its operations deferred.
        var body=records[0].Bytes;
        TauComputeWarmRecord Bad(string action,int index)=>records[0] with{Action=action,ActionDigest="sha256:"+new string((char)('a'+index),64)};
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,options);
            run.Hydrate([Bad("[]",0),Bad("{\"operation\"",1),Bad("{\"codec\":{},\"operation\":3}",2),Bad("{\"codec\":{}}",3),Bad("{\"operation\":\"voxels.sphere\"}",4)]);library.TauComputeReuse=run;
            Assert.Equal(5L,run.Hydrated);
            Assert.Equal(cold.Offset,LazySphere(library,true));Assert.Equal(0L,run.Hits);Assert.Equal(0L,run.Materialized);
            library.TauComputeReuse=null;
        }
        // A layout record too short to carry its index count is registered under no index count and never looked up.
        using(var library=new Library(.5f)){
            using var run=new TauComputeRun(library,options);
            var header=body.AsSpan(0,TauComputeStoredCodec.HeaderBytes).ToArray();
            run.Hydrate([records[0] with{Codec="picogk.layout",Bytes=[..header,1,2,3]}]);Assert.Equal(1L,run.Hydrated);
            var call=new TauComputeCall("mesh.normals",ComputeLayoutCodec.Arguments(Matrix4x4.Identity,Matrix4x4.Identity));
            Assert.Null(run.LookupLayout(call,3,()=>throw new InvalidOperationException("A layout with no record of its shape is not digested."),out _));
        }
    }

    [Fact]
    public void RecordOfTheSameOperationWithOtherArgumentsDoesNotKeyALookup()
    {
        var options=GateOptions(GateNever);
        string Arguments(Matrix4x4 matrix)=>JsonSerializer.Serialize(new SortedDictionary<string,object>(StringComparer.Ordinal){["algorithm"]="matrix",
            ["matrix"]=new[]{matrix.M11,matrix.M12,matrix.M13,matrix.M14,matrix.M21,matrix.M22,matrix.M23,matrix.M24,matrix.M31,matrix.M32,matrix.M33,matrix.M34,matrix.M41,matrix.M42,matrix.M43,matrix.M44}
                .Select(value=>BitConverter.SingleToUInt32Bits(value).ToString("x8")).ToArray()});
        // A preloaded transform record for GateMove over some other mesh: registered by name, never looked up here.
        var action=options.CanonicalAction(new("mesh.transform",Arguments(GateMove)),[new("content","source","sha256:"+new string('0',64))]);
        var digest="sha256:"+Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(action)));
        var record=new TauComputeWarmRecord(action,digest,"sha256:"+new string('1',64),new byte[TauComputeStoredCodec.HeaderBytes+8],0,"picogk.indexed-mesh");
        var reference=GateReference();
        using var library=new Library(.5f);using var run=new TauComputeRun(library,options);run.Hydrate([record]);library.TauComputeReuse=run;
        Assert.Equal(1L,run.Hydrated);
        using var mesh=GateMesh(library);
        // Another matrix cannot hit that record: the transform runs first and, below the floor, its input is never digested.
        using(var other=mesh.mshCreateTransformed(Matrix4x4.CreateTranslation(3,2,1))){Assert.Equal(0L,run.InputDigests);Assert.Equal(1L,run.Unkeyed);}
        // The record's own operation and arguments may hit, so that transform is keyed first: its input is digested and it misses.
        using(var moved=mesh.mshCreateTransformed(GateMove)){Assert.Equal(reference,GateVertices(moved));}
        Assert.Equal(1L,run.InputDigests);Assert.Equal(1L,run.Unkeyed);Assert.Equal(0L,run.Hits);
        library.TauComputeReuse=null;
    }

    [Fact]
    public void MutationsAndComparisonsAreAdmittedUnderTheirNamesAndHitWhenRepeated()
    {
        using var library=new Library(.5f);using var run=new TauComputeRun(library,GateOptions(0));library.TauComputeReuse=run;
        (bool Equal,BBox3 Union,BBox3 Rendered) Program()
        {
            using var left=Voxels.voxSphere(library,Vector3.Zero,8f);using var right=Voxels.voxSphere(library,Vector3.UnitX*4,8f);
            var equal=left.bIsEqual(right);left.BoolAdd(right);left.CalculateProperties(out _,out var union);
            using var shell=new Mesh(right);using var target=Voxels.voxSphere(library,Vector3.UnitY*20,4f);target.RenderMesh(shell);target.CalculateProperties(out _,out var rendered);
            return(equal,union,rendered);
        }
        var cold=Program();var captures=run.Captures;var hits=run.Hits;
        // The comparison, the union and the rendered mesh were stored under their names, so the same program hits them.
        Assert.True(captures>=5);
        Assert.Equal(cold,Program());Assert.True(run.Hits>=hits+5);Assert.True(run.Applied>=1);
        library.TauComputeReuse=null;
    }
}
