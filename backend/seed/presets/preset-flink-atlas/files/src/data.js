// 章节内容（数据与渲染分离）。
// 想新增一章？在 chapters 数组里追加一个对象即可，卡片、阅读面板、进度和搜索都会自动识别。
// 字段说明：
//   id        唯一标识，用于保存阅读进度
//   title     标题
//   keywords  搜索关键词（中英文都可以）
//   summary   卡片上的两行简介
//   minutes   预计阅读时间（分钟）
//   takeaway  一句话要点
//   paragraphs 正文段落（4~6 段）
//   code      { language, caption, source } 代码片段

export const chapters = [
  {
    id: 'basics',
    title: '事件流基础',
    keywords: ['DataStream', 'Source', 'Sink', 'JobManager', 'TaskManager', '有界流', '无界流', 'Operator', '算子'],
    summary: '有界流与无界流、Source → Transformation → Sink 的流水线，以及 JobManager / TaskManager 的运行时角色。',
    minutes: 6,
    takeaway: 'Flink 用同一套 DataStream API 处理有界流和无界流，批处理只是流处理的特例。',
    paragraphs: [
      'Flink 是一个分布式、高性能的流处理引擎，它的核心抽象是"数据流"——一条持续产生、可能永不结束的记录序列。有界流（bounded stream，例如一个文件或一张表）处理完就会结束，这正是批处理；无界流（unbounded stream，例如 Kafka 中的一个 topic）永远不会结束，只能边到达边处理。Flink 用同一套 DataStream API 处理两种流，批模式只是流模式的一个特例。',
      '一个 Flink 作业由算子（Operator）组成：Source 负责读取外部数据（Kafka、Pulsar、文件、JDBC……），Transformation 负责转换（map、filter、keyBy、window、process……），Sink 负责把结果写到外部系统。算子之间通过数据交换通道连接，形成一张有向无环图（DAG），也就是首页里 Data Source → Processing → Transformation → Sink 这张图。',
      '运行时分为 JobManager 与 TaskManager 两类进程：JobManager 负责把作业图调度成执行图、协调检查点、处理故障恢复；TaskManager 是真正运行算子的工作进程，每个 TaskManager 拥有若干 task slot。一个算子的并行度（parallelism）决定它被切成多少个并行子任务（subtask），每个子任务处理数据的一个分片。',
      '数据在算子之间流动时，Flink 会把满足条件的算子链接成算子链（operator chaining），以减少序列化和网络传输——这就是为什么 map 后面紧跟 filter 通常不会产生网络 shuffle。真正引发网络传输的是改变数据分布的算子，例如 keyBy、rebalance、broadcast。',
      '学习 Flink 最好从一条最简单的流水线开始：读取数据、解析、按键聚合、写出。下面的代码就是一个完整的作业骨架，本手册后续章节都会在这条流水线上不断叠加新的概念。',
    ],
    code: {
      language: 'java',
      caption: '一个最小的 DataStream 作业：Kafka Source → 解析 → keyBy → Sink',
      source: `StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();

KafkaSource<String> source = KafkaSource.<String>builder()
    .setBootstrapServers("kafka:9092")
    .setTopics("orders")
    .setGroupId("order-stats")
    .setStartingOffsets(OffsetsInitializer.earliest())
    .build();

DataStream<Order> orders = env
    .fromSource(source, WatermarkStrategy.noWatermarks(), "orders-source")
    .map(json -> parse(json));              // Transformation

orders
    .keyBy(Order::getUserId)                 // 按用户分组
    .count()                                 // 每个用户的订单数
    .sinkTo(kafkaSink("order-counts"));      // Sink

env.execute("order-stats");`,
    },
  },
  {
    id: 'time-watermark',
    title: '时间与水位线',
    keywords: ['Watermark', '水位线', 'Event Time', 'Processing Time', '事件时间', '处理时间', 'forBoundedOutOfOrderness', 'withIdleness', '乱序'],
    summary: '三种时间的区别，Watermark 如何表示"事件时间已经处理到哪里"，以及有界乱序策略的延迟与正确性权衡。',
    minutes: 8,
    takeaway: 'Watermark = 已见最大事件时间 − 允许乱序时长；它是对"数据基本到齐"的承诺，而不是保证。',
    paragraphs: [
      '流处理中有三种时间：事件时间（Event Time，事件实际发生的时间，写在数据里）、摄入时间（Ingestion Time，数据进入 Flink 的时刻）和处理时间（Processing Time，算子处理到它时的机器时钟）。处理时间最简单、延迟最低，但无法正确应对乱序和重放；只要结果需要"正确"，就应当使用事件时间。',
      '事件时间的难题在于：流没有尽头，算子如何知道"某个时间点之前的数据都到齐了"？Flink 用 Watermark 回答这个问题。Watermark 是一种带时间戳 W 的特殊记录，随数据流一起流动，含义是：事件时间 ≤ W 的数据基本已经到齐，之后到达的更早数据被视为"迟到数据"。',
      '最常用的生成策略是"有界乱序"（bounded out-of-orderness）：Watermark = 目前见过的最大事件时间 − 允许乱序时长 D。例如 D = 5 秒，当前最大事件时间是 12:00:10，那么 Watermark 就是 12:00:05。D 越大，结果越完整但延迟越高；D 越小，延迟越低但更容易丢弃迟到数据。',
      'Watermark 由 Source 或紧随其后的 WatermarkStrategy 周期性生成（默认每 200ms），并随数据在算子之间传递。拥有多个输入的算子取所有输入 Watermark 的最小值，因此一个空闲（idle）的分区会"卡住"整条流水线——需要用 withIdleness 把空闲的 Source 标记为不参与 Watermark 计算。',
      'Watermark 只是"基本到齐"的承诺而不是保证：比当前 Watermark 更早的事件仍然可能到达，这类迟到事件默认会被窗口丢弃。可以用侧输出（side output）或允许延迟（allowed lateness）来处理它们，详见"窗口与触发器"一章，并在下方的 Watermark 实验室里亲手试一试。',
    ],
    code: {
      language: 'java',
      caption: '有界乱序 Watermark：允许 5 秒乱序，空闲 Source 不阻塞 Watermark',
      source: `WatermarkStrategy<Order> strategy = WatermarkStrategy
    .<Order>forBoundedOutOfOrderness(Duration.ofSeconds(5))  // Watermark = maxTs - 5s
    .withTimestampAssigner((order, recordTs) -> order.getEventTime())
    .withIdleness(Duration.ofSeconds(30));                    // 空闲分区不拖慢 Watermark

DataStream<Order> orders = env
    .fromSource(kafkaSource, strategy, "orders-source");`,
    },
  },
  {
    id: 'windows-triggers',
    title: '窗口与触发器',
    keywords: ['Window', 'Tumbling', 'Sliding', 'Session', '滚动窗口', '滑动窗口', '会话窗口', 'Trigger', '触发器', 'AllowedLateness', '允许延迟', 'SideOutput', '迟到'],
    summary: '滚动、滑动、会话三种窗口的分配规则，事件时间触发时机，以及迟到数据的两种处理方式。',
    minutes: 9,
    takeaway: '窗口在 Watermark ≥ end − 1 时触发；迟到数据默认被丢弃，可用允许延迟或侧输出挽回。',
    paragraphs: [
      '窗口（Window）把无界流切成有限的片段，这样才能做聚合。Flink 用 WindowAssigner 决定每条数据属于哪个窗口：滚动窗口（Tumbling）长度固定、互不重叠；滑动窗口（Sliding）长度固定、按步长（slide）滑动，一条数据可能同时属于多个窗口；会话窗口（Session）没有固定长度，它把"间隔小于 gap 的事件"归为一段，并在运行时动态合并。',
      '每个窗口都是一个左闭右开的时间区间 [start, end)，Flink 内部把 end − 1 作为窗口的最大时间戳（maxTimestamp）。对于事件时间窗口，默认的 EventTimeTrigger 会在 Watermark ≥ end − 1 时触发计算——换句话说，窗口输出的延迟就等于 Watermark 的延迟。',
      '窗口只能用在 KeyedStream 上：keyBy 之后，每个 key 独立维护自己的窗口和状态，同一 key 的数据总会被路由到同一个子任务。窗口触发时调用的函数可以是增量聚合（aggregate / reduce，每来一条数据就更新部分结果），也可以是全量处理（process，触发时遍历缓冲的全部数据），前者更省内存。',
      '迟到数据有两种处理方式。其一是"允许延迟"（allowedLateness）：窗口触发后继续保留状态一段时间，这段时间内到达的迟到数据会被加入并让窗口再次触发，直到 Watermark ≥ end − 1 + allowedLateness 时才真正清理状态。其二是侧输出（side output）：调用 sideOutputLateData() 把被丢弃的迟到数据收集到另一条流里，用于补偿计算或告警。',
      '触发器（Trigger）决定"何时计算"：除了默认的 EventTimeTrigger，还可以使用 ProcessingTimeTrigger、CountTrigger（每 N 条触发）或自定义触发器，实现"每 10 秒或每 1000 条输出一次"这类策略。触发器只负责发出计算信号，清除器（Evictor）则可以在计算前移除窗口中的某些数据。',
    ],
    code: {
      language: 'java',
      caption: '按键的 1 分钟滚动窗口：允许 10 秒延迟，并把更晚的数据送到侧输出',
      source: `SingleOutputStreamOperator<WindowResult> result = orders
    .keyBy(Order::getProductId)
    .window(TumblingEventTimeWindows.of(Time.minutes(1)))
    .allowedLateness(Time.seconds(10))                 // 触发后仍接受 10 秒内的迟到数据
    .sideOutputLateData(lateTag)                       // 更晚的数据进入侧输出
    .aggregate(new CountAggregate(), new WindowInfo());

// 迟到数据可以在另一条流里单独处理（落库、告警、补偿）
DataStream<Order> lateOrders = result.getSideOutput(lateTag);`,
    },
  },
  {
    id: 'state-checkpoints',
    title: '状态与容错检查点',
    keywords: ['State', '状态', 'KeyedState', 'ValueState', 'OperatorState', 'Checkpoint', '检查点', 'Barrier', 'Savepoint', 'RocksDB', 'TTL'],
    summary: 'Keyed State 与 Operator State 的区别，检查点屏障如何生成一致性快照，以及状态后端与 Savepoint 的选择。',
    minutes: 9,
    takeaway: 'Checkpoint 定期生成一致性快照并在故障时恢复；Savepoint 是手动触发的完整快照，用于升级和迁移。',
    paragraphs: [
      '流计算几乎都需要"记忆"：统计累计销量要记住上一个总和，检测模式要记住最近的事件。Flink 把这些记忆叫做状态（State），并把它做成一等公民——由框架统一管理、持久化和恢复。状态分为 Keyed State（每个 key 一份，只能用在 KeyedStream 上）和 Operator State（每个算子并行实例一份，典型用法是 Kafka Source 记录每个分区的 offset）。',
      'Keyed State 有五种基本形式：ValueState（单个值）、ListState（列表）、MapState（键值对）、ReducingState 和 AggregatingState（随数据增量合并的聚合值）。状态通过 RuntimeContext 获取，按 key 隔离，并且天然是并发安全的，因为同一个 key 永远在同一个子任务上处理。',
      'Checkpoint 是 Flink 容错的核心：JobManager 定期向数据流注入检查点屏障（barrier），屏障随数据流动；算子在收到所有输入通道的屏障之后，把自己的状态异步快照到远程存储（HDFS、S3……），并向 JobManager 确认。一旦发生故障，作业从最近一次完成的检查点恢复状态，并让 Source 回放到对应位置（例如 Kafka offset），从而保证状态的一致性。',
      '状态后端（State Backend）决定状态如何存储：HashMapStateBackend 把状态放在 TaskManager 的 JVM 堆内存里，适合小状态、低延迟；EmbeddedRocksDBStateBackend 把状态放在本地 RocksDB 中，支持增量检查点（incremental checkpoint），适合超大状态，但读写需要序列化。状态后端可以与不同的检查点存储自由组合。',
      'Checkpoint 是自动的、面向故障恢复的；Savepoint 则是手动触发的完整快照，用于升级、迁移或 A/B 回滚，两者格式兼容，都依赖给算子设置稳定的 uid。另外不要让状态无限增长：给 Keyed State 设置 TTL（StateTtlConfig），过期的状态会被自动清理。',
    ],
    code: {
      language: 'java',
      caption: 'ValueState + 检查点配置：RocksDB 增量检查点、状态 TTL',
      source: `env.enableCheckpointing(60_000);                         // 每 60 秒一次检查点
env.getCheckpointConfig().setCheckpointingMode(CheckpointingMode.EXACTLY_ONCE);
env.setStateBackend(new EmbeddedRocksDBStateBackend());
env.getCheckpointConfig().setIncrementalCheckpointsEnabled(true);

// 带 TTL 的 Keyed State：30 分钟未访问即过期
StateTtlConfig ttl = StateTtlConfig
    .newBuilder(Time.minutes(30))
    .setUpdateType(StateTtlConfig.UpdateType.OnCreateAndWrite)
    .cleanupFullSnapshot()
    .build();
ValueStateDescriptor<Double> desc = new ValueStateDescriptor<>("sum", Double.class);
desc.enableTimeToLive(ttl);
this.sum = getRuntimeContext().getState(desc);`,
    },
  },
  {
    id: 'parallelism-shuffle',
    title: '并行度与数据交换',
    keywords: ['Parallelism', '并行度', 'Operator Chain', '算子链', 'Slot', 'keyBy', 'rebalance', 'broadcast', 'KeyGroup', '数据倾斜', 'shuffle'],
    summary: '并行度与 slot 的关系，forward / keyBy / rebalance / broadcast 等数据交换策略，以及数据倾斜的排查思路。',
    minutes: 7,
    takeaway: 'keyBy 按 key 哈希把数据路由到固定子任务，这是 Keyed State 和窗口正确工作的前提。',
    paragraphs: [
      'Flink 作业的并行度可以在多个层级设置：作业级（默认值）、算子级（setParallelism）和执行环境级。每个算子根据并行度被切成多个并行子任务，而 TaskManager 的 slot 数量决定最多能同时运行多少个子任务。slot 共享（默认开启）允许不同算子的子任务放进同一个 slot，因此作业所需的 slot 数通常等于最大算子并行度，而不是所有算子并行度之和。',
      '算子之间的数据如何分发，由数据交换策略决定：forward 把数据一对一传给下游同序号的子任务；rebalance 以轮询方式把数据均匀分发到所有下游子任务，常用于缓解数据倾斜；shuffle 随机分发；broadcast 把每条数据复制给所有下游子任务；global 把所有数据发往第一个子任务；rescale 与 rebalance 类似，但只在一小部分子任务之间分发，适合层级化的拓扑。',
      'keyBy 是最重要的分发策略：它按 key 的哈希值把数据路由到固定的下游子任务，保证相同 key 的数据永远落在同一处——这是 Keyed State 和窗口能够正确工作的前提。Flink 内部先把 key 映射到 key group（默认最大并行度 128，因此最多 128 个 group），再把 key group 均分给各子任务；这样在作业改并行度或故障恢复时，只需重新分配 key group，而不必重新计算每个 key 的归属。',
      '算子链（operator chaining）：当两个算子并行度相同且是 forward 分发时，Flink 会把它们合并成一个 task，在同一个线程里执行，数据以方法调用的形式传递，几乎没有序列化开销。keyBy、rebalance 等策略会打断算子链、引入网络 shuffle；合理设置并行度、避免不必要的 shuffle，是 Flink 作业调优的基础。',
      '排查并行度问题的常用手段是 Flink Web UI：算子级别的指标会显示每个子任务接收的记录数和忙闲程度。如果某些子任务收到的记录远多于其他子任务，就说明出现了数据倾斜，可以通过给 key 加盐、两阶段聚合或调整并行度来缓解。',
    ],
    code: {
      language: 'java',
      caption: '不同算子设置不同并行度，并用 rebalance 消除 Source 分区不均',
      source: `DataStream<String> lines = env
    .addSource(kafkaSource).setParallelism(4)          // Source 并行度 = 分区数
    .uid("kafka-source");                               // 稳定的 uid，便于从 Savepoint 恢复

lines.rebalance()                                       // 打散，避免分区数据不均
    .map(new Parse())
    .setParallelism(8)
    .keyBy(Order::getUserId)                            // 按 key 哈希路由
    .window(TumblingEventTimeWindows.of(Time.minutes(1)))
    .process(new PerUserWindow())
    .setParallelism(16)
    .addSink(new JdbcSink()).setParallelism(2);`,
    },
  },
  {
    id: 'exactly-once-sink',
    title: 'Exactly-Once 与 Sink',
    keywords: ['Exactly-Once', '精确一次', 'At-Least-Once', 'Checkpoint', 'TwoPhaseCommit', '两阶段提交', 'KafkaSink', 'FileSink', 'Elasticsearch', '幂等', '事务'],
    summary: 'Flink 内部精确一次与端到端精确一次的区别，幂等 Sink 与两阶段提交 Sink 的工作方式及各自适用场景。',
    minutes: 8,
    takeaway: '端到端精确一次需要 Sink 配合：幂等写入或基于检查点的两阶段提交。',
    paragraphs: [
      '"精确一次"（Exactly-Once）分为两个层次：Flink 内部状态借助检查点屏障和一致性快照，天然就是精确一次的；但端到端精确一次还要求 Sink 不会重复写入，或者重复写入没有副作用。因此整个流水线的真实语义由 Sink 决定，需要根据目标系统选择合适的写入方式。',
      '最简单的策略是幂等写入（idempotent）：每次用确定的 key 执行 upsert（例如按主键写入数据库、按文档 id 写入 Elasticsearch），重复写入只会覆盖成同样的结果。配合 Flink 的 at-least-once 模式，最终结果依然是正确的，代价是在故障重放期间可能出现短暂的不一致。',
      '真正的事务性 Sink 使用两阶段提交（Two-Phase Commit，2PC）：以 KafkaSink 为例，检查点开始时开启一个事务并预提交，所有算子完成检查点后再真正提交；如果发生故障则中止事务，下游消费者配置 isolation.level = read_committed 后只能读到已提交的数据。文件系统的 FileSink 也基于类似机制：文件先以 in-progress 状态写入，检查点完成后才变为 pending，并最终提交。',
      '要让两阶段提交生效，需要开启检查点并设置 CheckpointingMode.EXACTLY_ONCE，给 KafkaSink 设置 EXACTLY_ONCE 语义并提供事务超时时间（它必须小于 Kafka broker 的 transaction.max.timeout.ms 以及下游消费者的 max.poll.interval.ms）。Elasticsearch 官方连接器目前只提供 at-least-once 语义，因此通常通过幂等写入来保证结果正确。',
      '当出现严重背压时，检查点屏障可能很久才能对齐。Flink 提供非对齐检查点（unaligned checkpoints）：屏障可以越过缓冲区中的数据立即传播，用更大的快照换取更快的检查点完成。相关参数还有检查点超时和最小间隔，需要合理设置才能既保证恢复速度，又不过度占用 IO。',
    ],
    code: {
      language: 'java',
      caption: 'KafkaSink 的 EXACTLY_ONCE 模式：基于检查点的两阶段提交',
      source: `env.enableCheckpointing(30_000, CheckpointingMode.EXACTLY_ONCE);

KafkaSink<String> sink = KafkaSink.<String>builder()
    .setBootstrapServers("kafka:9092")
    .setRecordSerializer(KafkaRecordSerializationSchema.builder()
        .setTopic("order-counts")
        .setValueSerializationSchema(new SimpleStringSchema())
        .build())
    .setDeliveryDelay(Duration.ofSeconds(5))        // 仅 AT_LEAST_ONCE 模式使用
    .setProperty("transaction.timeout.ms", "900000") // 需小于 broker 的 max
    .setTransactionalIdPrefix("order-stats-")       // 事务 id 前缀，必须唯一
    .build();

orders.sinkTo(sink);`,
    },
  },
];

/** 在所有章节里查找匹配的章节（标题、关键词、简介，不区分大小写） */
export function searchChapters(query) {
  const q = query.trim().toLowerCase();
  if (!q) return chapters;
  return chapters.filter((c) => {
    const haystack = [c.title, c.summary, c.takeaway, ...c.keywords].join(' ').toLowerCase();
    return q.split(/\s+/).every((word) => haystack.includes(word));
  });
}
