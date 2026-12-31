# 1) 빌드: JDK로 jar를 만들고, 자주 바뀌는 것과 아닌 것을 층으로 나눔
FROM eclipse-temurin:21-jdk AS build
WORKDIR /build

# Gradle과 빌드 설정을 먼저 복사: 소스만 바뀌면 Gradle을 다시 받지 않음
COPY gradlew build.gradle settings.gradle ./
COPY gradle ./gradle
RUN ./gradlew --version

COPY src/main ./src/main
# 테스트와 정적 검사는 CI가 맡으므로 여기서는 jar만 만듦. 의존성은 빌드 캐시에 보관
RUN --mount=type=cache,target=/root/.gradle/caches ./gradlew bootJar --no-daemon
RUN java -Djarmode=tools -jar build/libs/*.jar extract --layers --launcher --destination layers

# 2) 실행: slim 이미지에 JRE와 애플리케이션만 담음 (JDK, Gradle, 소스는 들어가지 않음)
FROM debian:trixie-slim
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH="$JAVA_HOME/bin:$PATH" LANG=C.UTF-8
COPY --from=eclipse-temurin:21-jre $JAVA_HOME $JAVA_HOME

RUN useradd --system --no-create-home app
USER app
WORKDIR /app

# 바뀌는 일이 적은 순서. 코드만 고치면 마지막 층만 새로 만듦
COPY --from=build /build/layers/dependencies/ ./
COPY --from=build /build/layers/spring-boot-loader/ ./
COPY --from=build /build/layers/snapshot-dependencies/ ./
COPY --from=build /build/layers/application/ ./

EXPOSE 8080
ENTRYPOINT ["java", "org.springframework.boot.loader.launch.JarLauncher"]
